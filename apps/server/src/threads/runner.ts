/**
 * Runs threads: step 2 (analysis of the source post), then search rounds with filters
 * (steps 3, 4 and 6), and clips for the accepted heroes (step 5) beside them.
 */
import { afterRound, buildPlotPrompt, MINOR_BLOCK_REASON, parsePlot, plotJsonSchema, type PlotAnalysis, type ThreadMode } from '@xdao/shared';
import { pool } from '../db';
import { forThread } from '../llm/account';
import { generateJson, QuotaError } from '../llm';
import { listVideos, processClip } from '../clips/finder';
import { videosOff, youtube, youtubeRestUntil } from '../clips/gate';
import { watchesNow, watchHero } from '../clips/watch';
import { CLIP_HEROES, timecodes } from '@xdao/shared';
import { note } from './journal';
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

/** A thread dropped halfway this many times is not started anew, like a job of the writer. */
const MAX_RESUMES = 3;

async function stop(threadId: number, status: 'failed' | 'queued', error: string | null): Promise<void> {
  await pool.query(
    `update threads
        set status = $2, error = $3,
            finished_at = case when $2 = 'failed' then now() end,
            started_at  = case when $2 = 'queued' then null else started_at end,
            deadline_at = case when $2 = 'queued' then null else deadline_at end
      where id = $1 and status in ('queued', 'analyzing')`,
    [threadId, status, error],
  );
}

/**
 * Rounds go one after another, about three minutes each. With more threads at once the 40 minutes of
 * each would run out while it waits for the others: the rest stay in the queue, their clock not started.
 */
const SEARCHING_AT_ONCE = 3;

/** How long a thread waits for its post to be read and labelled before it is stopped with a reason. */
const POST_WAIT_MINUTES = 15;

/**
 * The operator stops a thread. What it has found stays; a round under way is finished by the models, but
 * nothing follows it. Null on success, otherwise what to say.
 */
export async function stopThread(threadId: number): Promise<string | null> {
  const { rowCount } = await pool.query(
    `update threads t
        set status = case when exists (select 1 from candidates c where c.thread_id = t.id and c.status = 'accepted') then 'partial' else 'failed' end,
            error = 'Остановлена вами.', finished_at = now(), stopped_at = now()
      where t.id = $1 and t.status not in ('done', 'partial', 'failed')`,
    [threadId],
  );
  if (rowCount) await note('wait', 'Нить остановлена вами.', threadId);
  return rowCount ? null : 'Эта нить уже закончена.';
}

/** Takes queued threads and analyses their source posts. Called from the dispatcher tick. */
export async function runQueuedThreads(): Promise<{ analyzed: number; failed: number; quotaHit: boolean }> {
  const result = { analyzed: 0, failed: 0, quotaHit: false };

  // One dispatcher, one pass at a time: a thread still "being analysed" here was dropped halfway,
  // by a dispatcher that was killed or by a database that went away.
  // Not for ever: see MAX_RESUMES.
  await pool.query(
    `update threads
        set status = case when resumed + 1 >= $1 then 'failed' else 'queued' end,
            error = case when resumed + 1 >= $1 then 'Разбор поста трижды обрывался вместе с диспетчером. Запустите нить ещё раз; если повторится, причина в журнале logs/worker.log.' else error end,
            finished_at = case when resumed + 1 >= $1 then now() else finished_at end,
            started_at = null, deadline_at = null, resumed = resumed + 1
      where status = 'analyzing'`,
    [MAX_RESUMES],
  );

  for (let i = 0; i < PER_TICK; i++) {
    // Claim one thread and start its clock.
    const claimed = await pool.query<Claimed>(
      `with next as (
         update threads t
            set status = 'analyzing', started_at = now(), error = null,
                deadline_at = now() + make_interval(mins => $1::int)
          where t.id = (
            -- A thread asked for by a link waits until the post is read (collect/bylink.ts) and the
            -- post is labelled, and a long post until its whole text is read and labelled.
            -- After POST_WAIT_MINUTES it is taken anyway: with what is known, or stopped with a reason.
            select q.id from threads q
              left join x_posts p on p.id = q.source_post_id
             where q.status = 'queued'
               and (select count(*) from threads a where a.status = 'searching') < ${SEARCHING_AT_ONCE}
               and (p.id is null
                    or p.involves_minor
                    or (p.text <> '' and p.labeled_at is not null and not p.text_cut and not p.label_cut)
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
      await stop(thread.id, 'failed', MINOR_BLOCK_REASON);
      result.failed++;
      continue;
    }
    if (thread.text === '') {
      await stop(
        thread.id,
        'failed',
        `За ${POST_WAIT_MINUTES} минут текст поста прочитать не удалось: сервис чтения по ссылке не отвечает. Попробуйте запустить нить ещё раз позже.`,
      );
      result.failed++;
      continue;
    }
    if (!thread.labeled) {
      await stop(thread.id, 'failed', `Пост не размечен за ${POST_WAIT_MINUTES} минут. Посмотрите в окне диспетчера, отвечает ли ИИ.`);
      result.failed++;
      continue;
    }

    await note('step', `Разбираю сюжет${thread.hero_name ? `: ${thread.hero_name}` : ''}, @${thread.author_handle}`, thread.id);
    try {
      const answer = await forThread(thread.id, () =>
        generateJson(buildPlotPrompt({ text: thread.text!, author: thread.author_handle!, heroName: thread.hero_name }), plotJsonSchema(), 'plot_analysis'),
      );
      const plot = parsePlot(answer.text);
      if (!plot) {
        await stop(thread.id, 'failed', 'Модель не смогла разобрать сюжет поста.');
        result.failed++;
        continue;
      }
      await pool.query(
        `insert into plot_analyses (thread_id, plot, shock_type, antagonist, hero_role, search_template, must_have, model, levels)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb)
         on conflict (thread_id) do update
           set plot = excluded.plot, shock_type = excluded.shock_type, antagonist = excluded.antagonist,
               hero_role = excluded.hero_role, search_template = excluded.search_template,
               must_have = excluded.must_have, model = excluded.model, levels = excluded.levels`,
        [thread.id, plot.plot, plot.shockType, plot.antagonist, plot.heroRole, plot.searchTemplate, JSON.stringify(plot.mustHave), answer.provider, JSON.stringify(plot.levels)],
      );
      await note('info', `Ядро залёта: ${plot.plot}${plot.mustHave.length > 0 ? `. Признаки: ${plot.mustHave.join('; ')}` : ''}`, thread.id);
      await pool.query(`update threads set status = 'searching', round = 1 where id = $1 and status = 'analyzing'`, [thread.id]);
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
  levels: PlotAnalysis['levels'];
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
            a.plot, a.shock_type, a.antagonist, a.hero_role, a.search_template, a.must_have, a.levels,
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
        await pool.query(`update threads set round = round + 1 where id = $1 and status = 'searching'`, [row.id]);
        return;
      }
      const error =
        outcome === 'failed'
          ? deadlinePassed
            ? 'Время вышло, подходящих героев не найдено.'
            : 'После трёх раундов подходящих героев не найдено.'
          : null;
      if (outcome === 'failed') {
        await pool.query(`update threads set status = 'failed', error = $2, finished_at = now() where id = $1 and status = 'searching'`, [row.id, error]);
        await note('drop', error!, row.id);
        result.finished++;
      } else {
        // Heroes are found: the thread now looks for their clips and ends after that.
        await pool.query(`update threads set status = 'clipping', search_outcome = $2 where id = $1 and status = 'searching'`, [row.id, outcome]);
        await note('step', `Поиск героев закончен, нашлось: ${accepted}. Теперь клипы`, row.id);
      }
    };

    // The list is minutes old by the time the last of its threads has its turn, and it may have been stopped since.
    // The same for its time: a round of the thread before it may have taken all that was left.
    const now = await pool.query<{ late: boolean }>(`select (deadline_at is not null and deadline_at <= now()) as late from threads where id = $1 and status = 'searching'`, [row.id]);
    if (!now.rowCount) continue;
    if (row.deadline_passed || now.rows[0]!.late) {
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
      levels: Array.isArray(row.levels) ? row.levels : [],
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
      round = await forThread(row.id, () => runSearchRound(ctx));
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
    // Stopped during its round, with nobody found by then: what the round has brought is there to be used.
    await pool.query(
      `update threads set status = 'partial' where id = $1 and status = 'failed' and stopped_at is not null
          and exists (select 1 from candidates where thread_id = $1 and status = 'accepted')`,
      [row.id],
    );
  }
  return result;
}

/** Heroes whose clips are looked for at the same time. Most of the time goes into waiting for YouTube and the models. */
const CLIPS_AT_ONCE = 3;
const CLIP_ATTEMPTS = 2;
/** A hero whose videos were refused comes up again after this: every try costs questions to a model. */
const PUT_OFF_MS = 20 * 60_000;

/** One line in the thread's journal for each rest of YouTube. */
const toldOfRest = new Map<number, number | null>();

/**
 * While YouTube gives no videos, the heroes of running threads get the links to them all the same:
 * the operator can record a stretch from them at once. YouTube still answers searches (see listVideos).
 */
async function linksDuringRest(busy: number[], room: number): Promise<{ id: number; thread_id: number; name: string; story: string; counterpart: string | null }[]> {
  const until = youtubeRestUntil();
  if ((until === null && !videosOff()) || room <= 0) return [];
  const { rows } = await pool.query<{ id: number; thread_id: number; name: string; story: string; counterpart: string | null }>(
    `select c.id, c.thread_id, c.name, c.story, c.counterpart
       from candidates c join threads t on t.id = c.thread_id
      where t.status in ('searching', 'clipping') and c.status = 'accepted' and c.clip_state = 'pending' and c.found_videos is null
        and (c.clip_started_at is null or c.clip_started_at < now() - interval '1 hour')
        and not exists (select 1 from post_jobs j where j.candidate_id = c.id and j.kind = 'clip' and j.state in ('queued', 'running'))
        and ${WITH_CLIP} and not (c.id = any($1::int[]))
      order by t.started_at, c.fame_score desc nulls last, c.id limit $2`,
    [busy, room],
  );
  for (const c of rows) {
    if (toldOfRest.has(c.thread_id) && toldOfRest.get(c.thread_id) === until) continue;
    toldOfRest.set(c.thread_id, until);
    if (until === null) {
      await note('info', `${youtube.searchResting() ? 'YouTube сейчас отказывает в поиске, ссылки на ролики собираю через веб-поиск' : 'Ищу ролики на YouTube'}. ${watchesNow() ? 'Потом ИИ посмотрит их и назовёт отрезок' : 'Отрезок запишете сами: «Записать отрезок» у ролика'}`, c.thread_id);
      continue;
    }
    await note('wait', `${youtube.searchResting() ? 'YouTube сейчас отказывает серверу и в поиске, ссылки на ролики собираю через веб-поиск' : 'Ищу ролики на YouTube. Скачивать их на сервер YouTube сейчас не даёт'}, вырезать клипы панель попробует через ${Math.max(1, Math.round((until - Date.now()) / 60_000))} мин`, c.thread_id);
  }
  return rows;
}

/** YouTube kept refusing until the thread's time was up: its heroes are still looked after for a day, behind the running threads. */
const LATE_CLIPS = `(t.status in ('done', 'partial') and t.stopped_at is null and t.finished_at > now() - interval '1 day')`;

/** The heroes a thread looks for clips for: the best known ones. The rest get a clip when the operator asks. */
const WITH_CLIP = `c.id in (select b.id from candidates b where b.thread_id = c.thread_id and b.status = 'accepted'
                            order by b.fame_score desc nulls last, b.id limit ${CLIP_HEROES})`;

/** Between two heroes of finished threads whose links are collected: nobody waits for them, and YouTube is asked rarely. */
const LINKS_GAP_MS = 2 * 60_000;

/** A hero of a finished thread who has neither a clip nor a link: one with a ready text first, then the newest. */
async function withoutLinks(skip: number[]): Promise<{ id: number; thread_id: number; name: string; story: string; counterpart: string | null } | null> {
  const { rows } = await pool.query<{ id: number; thread_id: number; name: string; story: string; counterpart: string | null }>(
    `select c.id, c.thread_id, c.name, c.story, c.counterpart
       from candidates c join threads t on t.id = c.thread_id
      where t.status in ('done', 'partial') and c.status = 'accepted' and c.clip_state <> 'found'
        -- Those listed by a search of the web alone get YouTube's own search too.
        and (c.found_videos is null or (c.clip_state = 'pending' and c.found_videos @> '{"web": true, "done": true}'))
        and c.hidden_at is null and c.posted_at is null and c.clip_started_at is null and not (c.id = any($1::int[]))
        and not exists (select 1 from post_jobs j where j.candidate_id = c.id and j.state in ('queued', 'running'))
      order by (c.post_text is not null) desc, c.thread_id desc, c.fame_score desc nulls last limit 1`,
    [skip],
  );
  return rows[0] ?? null;
}

type Subject = { id: number; thread_id: number; name: string };

async function noteLinks(c: Subject): Promise<void> {
  const { rows } = await pool.query<{ n: number | null }>(`select jsonb_array_length(found_videos->'videos') as n from candidates where id = $1`, [c.id]);
  const n = rows[0]?.n ?? 0;
  await note(n > 0 ? 'good' : 'drop', n > 0 ? `${c.name}: ссылок на ролики ${n}` : `${c.name}: роликов пока не нашлось`, c.thread_id);
}

/** The links are there; now which stretch of them to take. Trouble with it must not hold the thread up: there is a button for it too. */
async function nameStretch(c: Subject & { story: string; counterpart: string | null }, log: (message: string) => void): Promise<void> {
  if (!videosOff() || !watchesNow()) return;
  try {
    const dropped = async () => Boolean((await pool.query('select 1 from threads where id = $1 and stopped_at is not null', [c.thread_id])).rowCount);
    const found = await watchHero({ candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart, dropped });
    if (typeof found === 'object') await note('good', `${c.name}: отрезок ${timecodes(found.startS, found.endS)}`, c.thread_id);
    else if (found === 'none') await note('drop', `${c.name}: в первых роликах нужного места нет`, c.thread_id);
  } catch (err) {
    log(`нить ${c.thread_id}: отрезок для «${c.name}»: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function noteClip(c: Subject): Promise<void> {
  const { rows } = await pool.query<{ clip_state: string; clip_note: string | null }>('select clip_state, clip_note from candidates where id = $1', [c.id]);
  const r = rows[0];
  if (r?.clip_state === 'found') await note('good', `${c.name}: клип найден`, c.thread_id);
  else if (r && r.clip_state !== 'pending') await note('drop', `${c.name}: клипа нет. ${r.clip_note ?? ''}`, c.thread_id);
}

/**
 * Looks for clips for the accepted heroes, several at once, until told to stop. It does not wait for the
 * search to end: while the next round looks for more heroes, the ones already accepted get their clips.
 * A thread ends when its best known heroes have been tried or its 40 minutes are up;
 * the clips still missing are looked for a day longer, behind the running threads.
 */
export async function runClips(stopping: () => boolean, log: (message: string) => void): Promise<void> {
  const running = new Map<number, { thread: number; work: Promise<void> }>();
  let restUntil = 0;
  const put = new Map<number, number>();
  const listed = new Map<number, number>();
  let linksAt = 0;
  while (!stopping()) {
    try {
      if (youtube.resting() && Date.now() >= restUntil) {
        // Heroes of running threads first: somebody waits for them.
        // One that failed is not asked for again and again: a search of the web costs the most.
        const tried = [...listed].filter(([, at]) => Date.now() - at < PUT_OFF_MS).map(([id]) => id);
        for (const c of await linksDuringRest([...running.keys(), ...tried], CLIPS_AT_ONCE - running.size)) {
          listed.set(c.id, Date.now());
          const work = forThread(c.thread_id, () => listVideos({ candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart }))
            .then((ended) => (ended === 'listed' ? noteLinks(c).then(() => forThread(c.thread_id, () => nameStretch(c, log))) : ended === 'wait' ? void (restUntil = Date.now() + 60_000) : undefined))
            .catch((err) => log(`нить ${c.thread_id}: ссылки для «${c.name}»: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => running.delete(c.id));
          running.set(c.id, { thread: c.thread_id, work });
        }
      }
      // Everybody else is served: the heroes of finished threads get their links, one by one.
      // Right after a rest YouTube still answers searches, and the first videos opened end in the next rest: then the
      // links of all heroes are collected at once, before any clip of a finished thread is tried.
      const hurry = youtube.refusing();
      let linksLeft = false;
      if ((hurry ? running.size < CLIPS_AT_ONCE : running.size === 0) && !youtube.searchResting() && Date.now() >= (hurry ? restUntil : Math.max(restUntil, linksAt))) {
        const c = await withoutLinks([...running.keys(), ...[...listed].filter(([, at]) => Date.now() - at < 6 * PUT_OFF_MS).map(([id]) => id)]);
        linksAt = Date.now() + LINKS_GAP_MS;
        linksLeft = hurry && c !== null;
        if (c) {
          listed.set(c.id, Date.now());
          const work = forThread(c.thread_id, () => listVideos({ candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart }, true))
            .then((ended) => {
              if (ended === 'listed') log(`нить ${c.thread_id}: ссылки на ролики для «${c.name}» собраны`);
              if (ended === 'wait') restUntil = Date.now() + 60_000;
            })
            .catch((err) => log(`нить ${c.thread_id}: ссылки для «${c.name}»: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => running.delete(c.id));
          running.set(c.id, { thread: c.thread_id, work });
        }
      }
      if (running.size < CLIPS_AT_ONCE && Date.now() >= restUntil && !youtube.resting()) {
        // While YouTube gives no videos, the links of all heroes come first: opening videos ends in the next rest.
        const linksFirst = youtube.refusing();
        const { rows } = await pool.query<{ id: number; thread_id: number; name: string; story: string; counterpart: string | null; unlisted: boolean }>(
          `select c.id, c.thread_id, c.name, c.story, c.counterpart, c.found_videos is null as unlisted
             from candidates c join threads t on t.id = c.thread_id
            where ((t.status in ('searching', 'clipping') and (t.deadline_at is null or t.deadline_at > now())) or (${LATE_CLIPS} and not $6))
              and c.status = 'accepted' and c.clip_state = 'pending' and c.clip_attempts < $1
              and (c.clip_started_at is null or c.clip_started_at < now() - interval '1 hour')
              and not exists (select 1 from post_jobs j where j.candidate_id = c.id and j.kind = 'clip' and j.state in ('queued', 'running'))
              and ${WITH_CLIP} and not (c.id = any($2::int[]))
            -- Of the finished threads the newest first, and whoever was refused last goes behind the others.
            order by ($5 and c.found_videos is null) desc, t.finished_at is not null, c.post_text is null, c.id = any($4::int[]), t.finished_at desc, t.started_at, c.fame_score desc nulls last, c.id
            limit $3`,
          [CLIP_ATTEMPTS, [...running.keys(), ...[...put].filter(([, at]) => Date.now() - at < PUT_OFF_MS).map(([id]) => id)], CLIPS_AT_ONCE - running.size, [...put.keys()], linksFirst, linksLeft || (linksFirst && [...running.keys()].some((id) => listed.has(id)))],
        );
        for (const c of rows) {
          const started = Date.now();
          const work = forThread(c.thread_id, () => (linksFirst && c.unlisted ? listVideos : processClip)({ candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart }))
            .then((ended) => {
              if (ended === 'done') {
                log(`нить ${c.thread_id}: клип для «${c.name}» проверен за ${Math.round((Date.now() - started) / 1000)} с`);
                return noteClip(c);
              }
              if (ended === 'listed') {
                log(`нить ${c.thread_id}: ссылки на ролики для «${c.name}» собраны`);
                return noteLinks(c);
              }
              if (ended === 'dropped') return log(`нить ${c.thread_id}: поиск клипа для «${c.name}» прекращён, нить остановлена`);
              put.set(c.id, Date.now());
              // Some videos of this one hero were not given: the others have no reason to wait.
              if (ended === 'put-off') return log(`нить ${c.thread_id}: клип для «${c.name}» отложен, YouTube не отдал часть его роликов`);
              log('нити: клипы ждут: исчерпан лимит ИИ или отказывает YouTube');
              restUntil = Date.now() + 60_000;
            })
            .catch((err) => log(`нить ${c.thread_id}: клип для «${c.name}»: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => running.delete(c.id));
          running.set(c.id, { thread: c.thread_id, work });
        }
      }

      const finished = await pool.query<{ id: number }>(
        `update threads t
            set status = coalesce(t.search_outcome, 'partial'), finished_at = now()
          where t.status = 'clipping' and not (t.id = any($1::int[]))
            and (t.deadline_at <= now()
                 -- While YouTube rests the thread has done its part as soon as the links are there: its heroes can be
                 -- written about, and the clips still missing are looked for after the rest (LATE_CLIPS).
                 or not exists (select 1 from candidates c
                                 where c.thread_id = t.id and c.status = 'accepted' and c.clip_state = 'pending' and c.clip_attempts < $2 and ${WITH_CLIP}
                                   and not ($3 and (c.found_videos is not null or c.id = any($4::int[])))))
          returning t.id`,
        [[...running.values()].map((r) => r.thread), CLIP_ATTEMPTS, youtube.resting(), [...listed.keys()]],
      );
      for (const t of finished.rows) {
        log(`нить ${t.id} завершена`);
        await note('step', 'Нить закончена. Героев можно открывать и писать посты', t.id);
      }
    } catch (err) {
      log(`клипы: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  await Promise.allSettled([...running.values()].map((r) => r.work));
}
