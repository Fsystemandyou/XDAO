/** The "Посты" section: every hero whose post is written, from all threads of the niche. */
import { tempoPerHour, type PostDraft, type PostTopic } from '@xdao/shared';
import { pool } from '../db';
import { loadSnapshots } from '../feed';
import { queryCandidates, toCandidate } from './results';

const LIMIT = 200;

/** Drafts first, newest on top; then what is already posted, latest on top. */
export async function listDrafts(nicheId: number): Promise<PostDraft[]> {
  const rows = await queryCandidates(
    `t.niche_id = $1 and c.status = 'accepted' and c.post_text is not null`,
    `(c.posted_at is null) desc, c.posted_at desc, c.written_at desc nulls last, c.thread_id desc, c.fame_score desc nulls last, c.id limit ${LIMIT}`,
    [nicheId],
  );
  const topics = await loadTopics([...new Set(rows.map((r) => r.thread_id))]);
  return rows.map((r) => ({
    threadId: r.thread_id,
    plot: r.plot,
    createdAt: (r.written_at ?? r.created_at).toISOString(),
    hidden: r.hidden_at !== null,
    topic: topics.get(r.thread_id) ?? null,
    hero: toCandidate(r),
  }));
}

/** The source posts of the threads with their latest views and pace. */
async function loadTopics(threadIds: number[]): Promise<Map<number, PostTopic>> {
  const { rows } = await pool.query<{ thread_id: number; post_id: string; url: string; author_handle: string }>(
    `select t.id as thread_id, p.id as post_id, p.url, p.author_handle
       from threads t join x_posts p on p.id = t.source_post_id
      where t.id = any ($1::int[])`,
    [threadIds],
  );
  const snapshots = await loadSnapshots(pool, [...new Set(rows.map((r) => r.post_id))]);
  const topics = new Map<number, PostTopic>();
  for (const r of rows) {
    const known = snapshots.get(r.post_id) ?? [];
    const last = known.at(-1);
    if (last) topics.set(r.thread_id, { url: r.url, author: r.author_handle, views: last.views, tempoPerHour: tempoPerHour(known), measuredAt: last.at });
  }
  return topics;
}

/** Puts a draft away or takes it back. Nothing is deleted. */
export async function setHidden(candidateId: number, hidden: boolean): Promise<boolean> {
  const res = await pool.query(`update candidates set hidden_at = case when $2 then coalesce(hidden_at, now()) else null end where id = $1 and status = 'accepted'`, [candidateId, hidden]);
  return (res.rowCount ?? 0) > 0;
}

/** Marks a draft as posted or takes the mark back. False when there is no such hero. */
export async function setPosted(candidateId: number, posted: boolean): Promise<boolean> {
  // A second click must not move the date of the first one.
  const res = await pool.query(
    `update candidates
        set posted_at = case when $2 then coalesce(posted_at, now()) else null end
      where id = $1 and status = 'accepted'`,
    [candidateId, posted],
  );
  return (res.rowCount ?? 0) > 0;
}
