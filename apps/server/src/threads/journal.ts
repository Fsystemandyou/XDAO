/** The journal of a thread: what it does and whom it turns down, in words for the operator. */
import type { ThreadEventKind, ThreadLog } from '@xdao/shared';
import { youtubeRestUntil } from '../clips/gate';
import { pool } from '../db';
import { currentThread } from '../llm/account';

const TEXT_MAX = 1200;
const SHOWN = 400;

/** Writes one line. Never throws: a journal that cannot be written must not stop the search. */
export async function note(kind: ThreadEventKind, text: string, threadId: number | null = currentThread()): Promise<void> {
  if (threadId === null || !text.trim()) return;
  try {
    await pool.query('insert into thread_events (thread_id, kind, text) values ($1, $2, $3)', [threadId, kind, text.trim().slice(0, TEXT_MAX)]);
  } catch (err) {
    console.error(`[нить ${threadId}] журнал: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** How long such things took lately, the middle half of them; null while there are too few to speak of. */
const span = (r: { n: number; low: number | null; high: number | null } | undefined) =>
  r && r.n >= 5 && r.low !== null && r.high !== null ? { low: Math.max(1, Math.round(Number(r.low))), high: Math.max(1, Math.round(Number(r.high))) } : null;

export async function loadThreadLog(threadId: number): Promise<ThreadLog | null> {
  const { rows } = await pool.query<{ status: ThreadLog['status']; error: string | null; started_at: Date | null; niche_id: number; plot: string | null; heroes: number }>(
    `select t.status, t.error, t.started_at, t.niche_id, a.plot,
            (select count(*)::int from candidates c where c.thread_id = t.id and c.status = 'accepted') as heroes
       from threads t left join plot_analyses a on a.thread_id = t.id where t.id = $1`,
    [threadId],
  );
  const t = rows[0];
  if (!t) return null;
  const events = await pool.query<{ id: string; at: Date; kind: ThreadEventKind; text: string }>(
    `select * from (select id, at, kind, text from thread_events where thread_id = $1 order by id desc limit ${SHOWN}) e order by id`,
    [threadId],
  );
  const times = async (sql: string) =>
    span(
      (
        await pool.query<{ n: number; low: number | null; high: number | null }>(
          `select count(*)::int as n, percentile_cont(0.25) within group (order by minutes) as low, percentile_cont(0.75) within group (order by minutes) as high
             from (${sql} order by t.id desc limit 40) m`,
          [t.niche_id],
        )
      ).rows[0],
    );
  return {
    status: t.status,
    error: t.error,
    startedAt: t.started_at?.toISOString() ?? null,
    plot: t.plot,
    heroes: t.heroes,
    usually: await times(`select extract(epoch from t.finished_at - t.started_at) / 60 as minutes from threads t where t.niche_id = $1 and t.status = 'done' and t.finished_at > t.started_at`),
    firstHero: await times(
      `select extract(epoch from (select min(c.created_at) from candidates c where c.thread_id = t.id and c.status = 'accepted') - t.started_at) / 60 as minutes
         from threads t where t.niche_id = $1 and t.started_at is not null and exists (select 1 from candidates c where c.thread_id = t.id and c.status = 'accepted' and c.created_at > t.started_at)`,
    ),
    youtubeRestUntil: ((until) => (until === null ? null : new Date(until).toISOString()))(youtubeRestUntil()),
    events: events.rows.map((e) => ({ id: Number(e.id), at: e.at.toISOString(), kind: e.kind, text: e.text })),
  };
}
