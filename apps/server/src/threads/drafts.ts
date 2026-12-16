/** The "Посты" section: every hero whose post is written, from all threads of the niche. */
import type { PostDraft } from '@xdao/shared';
import { pool } from '../db';
import { queryCandidates, toCandidate } from './results';

const LIMIT = 200;

/** Drafts first, newest on top; then what is already posted, latest on top. */
export async function listDrafts(nicheId: number): Promise<PostDraft[]> {
  const rows = await queryCandidates(
    `t.niche_id = $1 and c.status = 'accepted' and c.post_text is not null`,
    `(c.posted_at is null) desc, c.posted_at desc, c.written_at desc nulls last, c.thread_id desc, c.fame_score desc nulls last, c.id limit ${LIMIT}`,
    [nicheId],
  );
  return rows.map((r) => ({
    threadId: r.thread_id,
    plot: r.plot,
    createdAt: (r.written_at ?? r.created_at).toISOString(),
    hidden: r.hidden_at !== null,
    hero: toCandidate(r),
  }));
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
