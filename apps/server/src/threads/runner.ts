/**
 * Runs queued threads. Built so far: step 2, the analysis of the source post.
 * After it a thread waits in status "searching" for the hero search (next part of stage 4).
 */
import { buildPlotPrompt, parsePlot, plotJsonSchema } from '@xdao/shared';
import { pool } from '../db';
import { generateJson, geminiModel, QuotaError } from '../llm/gemini';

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
            select q.id from threads q
             where q.status = 'queued'
             order by q.created_at
             for update skip locked
             limit 1)
         returning t.id, t.source_post_id
       )
       select n.id, p.text, p.author_handle, h.name as hero_name, p.involves_minor,
              (p.labeled_at is not null) as labeled
         from next n
         left join x_posts p on p.id = n.source_post_id
         left join heroes h on h.id = p.hero_id`,
      [THREAD_DEADLINE_MINUTES],
    );
    const thread = claimed.rows[0];
    if (!thread) break;

    // The same checks as at creation, repeated here: the post may have been labelled since.
    if (thread.text === null || thread.author_handle === null) {
      await stop(thread.id, 'failed', 'Пост по этой ссылке ещё не собран. Добавьте его автора в источники или дождитесь сбора.');
      result.failed++;
      continue;
    }
    if (thread.involves_minor || !thread.labeled) {
      await stop(thread.id, 'failed', thread.involves_minor ? 'В посте несовершеннолетний.' : 'Пост ещё не размечен.');
      result.failed++;
      continue;
    }

    try {
      const answer = await generateJson(
        buildPlotPrompt({ text: thread.text, author: thread.author_handle, heroName: thread.hero_name }),
        plotJsonSchema(),
        'plot_analysis',
      );
      const plot = parsePlot(answer);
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
        [thread.id, plot.plot, plot.shockType, plot.antagonist, plot.heroRole, plot.searchTemplate, JSON.stringify(plot.mustHave), geminiModel()],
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
