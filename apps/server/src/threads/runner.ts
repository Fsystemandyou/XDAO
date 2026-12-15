/**
 * Runs threads: step 2 (analysis of the source post), then search rounds with filters
 * (steps 3, 4 and 6). Clips (step 5) are not built yet, so a thread ends after the search.
 */
import { afterRound, buildPlotPrompt, parsePlot, plotJsonSchema, type PlotAnalysis, type ThreadMode } from '@xdao/shared';
import { pool } from '../db';
import { generateJson, QuotaError } from '../llm';
import { processClip } from '../clips/finder';
import { runSearchRound, type ThreadContext } from './search';

/** A thread hands over whatever it has found this long after it starts. */
export const THREAD_DEADLINE_MINUTES = 40;
const PER_TICK = 3;

interface Claimed {
  id: number;
  text: string | null;
  author_handle: string | null;
  hero_name: string | null;
  involves_minor: boolean | null;
  labeled: boolean | null;
}

async function stop(threadId: number, status: 'failed' | 'queued', error: string | null): Promise<void> {
  await pool.query(
    `update threads
        set status = $2, error = $3,
            finished_at = case when $2 = 'failed' then now() end,
            started_at  = case when $2 = 'queued' then null else started_at end,
            deadline_at = case when $2 = 'queued' then null else deadline_at end
      where id = $1`,
    [threadId, status, error],
  );
}

/** How long a thread waits for its post to be read and labelled before it is stopped with a reason. */
const POST_WAIT_MINUTES = 15;

/** Takes queued threads and analyses their source posts. Called from the dispatcher tick. */
export async function runQueuedThreads(): Promise<{ analyzed: number; failed: number; quotaHit: boolean }> {
  const result = { analyzed: 0, failed: 0, quotaHit: false };

  for (let i = 0; i < PER_TICK; i++) {
    // Claim one thread and start its clock.
    const claimed = await pool.query<Claimed>(
      `with next as (
         update threads t
            set status = 'analyzing', started_at = now(), error = null,
                deadline_at = now() + make_interval(mins => $1::int)
          where t.id = (
            -- A thread asked for by a link waits until an agent has read the post and the
            -- post is labelled; after POST_WAIT_MINUTES it is taken anyway and stopped with a reason.
            select q.id from threads q
              left join x_posts p on p.id = q.source_post_id
             where q.status = 'queued'
               and (p.id is null
                    or p.involves_minor
                    or (p.text <> '' and p.labeled_at is not null)
                    or q.created_at < now() - make_interval(mins => $2::int))
             order by q.created_at
             for update of q skip locked
             limit 1)
         returning t.id, t.source_post_id
       )
       select n.id, p.text, p.author_handle, h.name as hero_name, p.involves_minor,
              (p.labeled_at is not null) as labeled
         from next n
         left join x_posts p on p.id = n.source_post_id
         left join heroes h on h.id = p.hero_id`,
      [THREAD_DEADLINE_MINUTES, POST_WAIT_MINUTES],
    );
    const thread = claimed.rows[0];
    if (!thread) break;

    if (thread.text === null || thread.author_handle === null) {
      await stop(thread.id, 'failed', 'Пост этой нити не найден в базе.');
      result.failed++;
      continue;
    }
    if (thread.involves_minor) {
      await stop(thread.id, 'failed', 'В посте несовершеннолетний.');
      result.failed++;
      continue;
    }
    if (thread.text === '') {
      await stop(
        thread.id,
        'failed',
        `За ${POST_WAIT_MINUTES} минут агент не прочитал текст поста. Проверьте, что агент запущен и аккаунт X работает. Если в посте нет текста, сюжет разобрать не из чего.`,
      );
      result.failed++;
      continue;
    }
    if (!thread.labeled) {
      await stop(thread.id, 'failed', `Пост не размечен за ${POST_WAIT_MINUTES} минут. Посмотрите в окне диспетчера, отвечает ли ИИ.`);
      result.failed++;
      continue;
    }

    try {
      const answer = await generateJson(
        buildPlotPrompt({ text: thread.text, author: thread.author_handle, heroName: thread.hero_name }),
        plotJsonSchema(),
        'plot_analysis',
      );
      const plot = parsePlot(answer.text);
      if (!plot) {
        await stop(thread.id, 'failed', 'Модель не смогла разобрать сюжет поста.');
        result.failed++;
        continue;
      }
      await pool.query(
        `insert into plot_analyses (thread_id, plot, shock_type, antagonist, hero_role, search_template, must_have, model)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         on conflict (thread_id) do update
           set plot = excluded.plot, shock_type = excluded.shock_type, antagonist = excluded.antagonist,
               hero_role = excluded.hero_role, search_template = excluded.search_template,
               must_have = excluded.must_have, model = excluded.model`,
        [thread.id, plot.plot, plot.shockType, plot.antagonist, plot.heroRole, plot.searchTemplate, JSON.stringify(plot.mustHave), answer.provider],
      );
      await pool.query(`update threads set status = 'searching', round = 1 where id = $1`, [thread.id]);
      result.analyzed++;
    } catch (err) {
      if (err instanceof QuotaError) {
        // Not the thread's fault: back to the queue, clock reset, try on a later tick.
        await stop(thread.id, 'queued', null);
        result.quotaHit = true;
        break;
      }
      await stop(thread.id, 'failed', err instanceof Error ? err.message.slice(0, 300) : 'Неизвестная ошибка.');
      result.failed++;
    }
  }
  return result;
}

type SearchingRow = {
  id: number;
  niche_id: number;
  mode: ThreadMode;
  round: number;
  source_post_id: string | null;
  deadline_passed: boolean;
  hero_name: string | null;
  plot: string;
  shock_type: string | null;
  antagonist: string | null;
  hero_role: string | null;
  search_template: string;
  must_have: string[];
  min_story_year: number;
  repeat_window_days: number;
  min_fame: number;
};

/**
 * Advances threads that are searching: one round per thread per call.
 * A thread finishes when it has five accepted heroes, after three rounds, or
 * when its 40 minutes are up; in the last two cases it hands over what it found.
 */
export async function runSearchingThreads(): Promise<{ rounds: number; finished: number; quotaHit: boolean }> {
  const result = { rounds: 0, finished: 0, quotaHit: false };
  const threads = await pool.query<SearchingRow>(
    `select t.id, t.niche_id, t.mode, t.round, t.source_post_id,
            (t.deadline_at is not null and t.deadline_at <= now()) as deadline_passed,
            h.name as hero_name,
            a.plot, a.shock_type, a.antagonist, a.hero_role, a.search_template, a.must_have,
            n.min_story_year, n.repeat_window_days, n.min_fame
       from threads t
       join plot_analyses a on a.thread_id = t.id
       join niches n on n.id = t.niche_id
       left join x_posts p on p.id = t.source_post_id
       left join heroes h on h.id = p.hero_id
      where t.status = 'searching'
      order by t.started_at`,
  );

  for (const row of threads.rows) {
    const acceptedBefore = async () =>
      (await pool.query<{ n: number }>(`select count(*)::int as n from candidates where thread_id = $1 and status = 'accepted'`, [row.id])).rows[0]?.n ?? 0;

    const finish = async (accepted: number, deadlinePassed: boolean) => {
      const outcome = afterRound(accepted, row.round, deadlinePassed);
      if (outcome === 'next_round') {
        await pool.query('update threads set round = round + 1 where id = $1', [row.id]);
        return;
      }
      const error =
        outcome === 'failed'
          ? deadlinePassed
            ? 'Время вышло, подходящих героев не найдено.'
            : 'После трёх раундов подходящих героев не найдено.'
          : null;
      if (outcome === 'failed') {
        await pool.query(`update threads set status = 'failed', error = $2, finished_at = now() where id = $1`, [row.id, error]);
        result.finished++;
      } else {
        // Heroes are found: the thread now looks for their clips and ends after that.
        await pool.query(`update threads set status = 'clipping', search_outcome = $2 where id = $1`, [row.id, outcome]);
      }
    };

    if (row.deadline_passed) {
      await finish(await acceptedBefore(), true);
      continue;
    }

    const plot: PlotAnalysis = {
      plot: row.plot,
      shockType: row.shock_type,
      antagonist: row.antagonist,
      heroRole: row.hero_role,
      searchTemplate: row.search_template,
      mustHave: Array.isArray(row.must_have) ? row.must_have : [],
    };
    const ctx: ThreadContext = {
      id: row.id,
      nicheId: row.niche_id,
      mode: row.mode,
      round: Math.max(1, row.round),
      sourcePostId: row.source_post_id,
      heroName: row.hero_name,
      plot,
      minStoryYear: row.min_story_year,
      repeatWindowDays: row.repeat_window_days,
      minFame: row.min_fame,
    };

    let round: Awaited<ReturnType<typeof runSearchRound>>;
    try {
      round = await runSearchRound(ctx);
    } catch (err) {
      // A round that broke still counts as a round: otherwise the same paid search would be
      // repeated on every tick until the deadline.
      console.error(`[thread ${row.id}] раунд ${ctx.round} сорвался: ${err instanceof Error ? err.message : String(err)}`);
      result.rounds++;
      await finish(await acceptedBefore(), false);
      continue;
    }
    if (round.quotaHit) {
      // Nobody could search: keep the round number and try again on a later tick, until the deadline.
      result.quotaHit = true;
      continue;
    }
    result.rounds++;
    await finish(await acceptedBefore(), false);
  }
  return result;
}

const CLIPS_PER_TICK = 2;

/**
 * Looks for clips for the accepted heroes of threads in "clipping".
 * A thread ends when every hero has been tried or its 40 minutes are up;
 * heroes without a clip stay in the results, marked as such.
 */
export async function runClippingThreads(): Promise<{ clips: number; finished: number; quotaHit: boolean }> {
  const result = { clips: 0, finished: 0, quotaHit: false };
  const threads = await pool.query<{ id: number; deadline_passed: boolean }>(
    `select id, (deadline_at is not null and deadline_at <= now()) as deadline_passed
       from threads where status = 'clipping' order by started_at`,
  );

  for (const thread of threads.rows) {
    const pending = thread.deadline_passed
      ? { rows: [] }
      : await pool.query<{ id: number; name: string; story: string; counterpart: string | null }>(
          `select id, name, story, counterpart from candidates
            where thread_id = $1 and status = 'accepted' and clip_state = 'pending' and clip_attempts < 2
            order by fame_score desc nulls last, id
            limit $2`,
          [thread.id, CLIPS_PER_TICK],
        );

    let waiting = false;
    for (const c of pending.rows) {
      const done = await processClip({ candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart });
      if (!done) {
        result.quotaHit = true;
        waiting = true;
        break;
      }
      result.clips++;
    }
    if (waiting) continue;

    const left = await pool.query<{ n: number }>(
      `select count(*)::int as n from candidates
        where thread_id = $1 and status = 'accepted' and clip_state = 'pending' and clip_attempts < 2`,
      [thread.id],
    );
    if (thread.deadline_passed || (left.rows[0]?.n ?? 0) === 0) {
      await pool.query(
        `update threads
            set status = case when $2 then 'partial' else coalesce(search_outcome, 'partial') end,
                finished_at = now()
          where id = $1`,
        [thread.id, thread.deadline_passed],
      );
      result.finished++;
    }
  }
  return result;
}
