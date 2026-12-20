/** Finds which of the panel's texts the team's published posts were made from, and marks those texts as posted. */
import { matchPublished } from '@xdao/shared';
import { pool } from '../db';
import { setPosted } from '../threads/drafts';

/** Older posts went out before the text they are compared with, or have had their say. */
const LOOK_BACK_DAYS = 60;

/** Returns how many posts were recognised. */
export async function linkPublished(nicheId: number): Promise<number> {
  const posts = await pool.query<{ id: string; text: string; posted_at: Date }>(
    `select p.id, p.text, p.posted_at from x_posts p
       join own_accounts a on a.id = p.own_account_id and a.removed_at is null
      where p.niche_id = $1 and p.text <> '' and p.posted_at > now() - make_interval(days => $2::int)
        and not exists (select 1 from candidates c where c.posted_post_id = p.id)`,
    [nicheId, LOOK_BACK_DAYS],
  );
  if (posts.rows.length === 0) return 0;
  const written = await pool.query<{ id: number; post_text: string; post_prev: string | null; created_at: Date; not_posts: string[] }>(
    `select c.id, c.post_text, c.post_prev, c.created_at, c.not_posts
       from candidates c join threads t on t.id = c.thread_id
      where t.niche_id = $1 and c.status = 'accepted' and c.post_text is not null and c.posted_post_id is null`,
    [nicheId],
  );
  const found = matchPublished(
    posts.rows.map((p) => ({ postId: p.id, text: p.text, postedAt: p.posted_at.toISOString() })),
    written.rows.map((w) => ({ id: w.id, texts: [w.post_text, w.post_prev ?? ''], createdAt: w.created_at.toISOString(), not: w.not_posts })),
  );
  let linked = 0;
  for (const f of found) {
    const post = posts.rows.find((p) => p.id === f.postId)!;
    const refusal = await setPosted(f.id, true, { found: f.postId, at: post.posted_at });
    if (refusal) console.error(`${new Date().toISOString()} [наши посты] пост ${f.postId}, герой ${f.id}: ${refusal}`);
    else linked++;
  }
  return linked;
}
