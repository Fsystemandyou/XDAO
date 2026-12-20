/** What the accounts write about, counted from the labelled posts of the last three months. */
import { accountNiche, type AccountNiche } from '@xdao/shared';
import { pool } from '../db';

const KEPT_MS = 5 * 60_000;
const kept = new Map<number, { at: number; niches: Promise<Map<string, AccountNiche>> }>();

async function count(nicheId: number): Promise<Map<string, AccountNiche>> {
  const { rows } = await pool.query<{ author: string; topic: string; posts: number }>(
    // A repost stands under the name of whoever made it, and is somebody else's words: it still says what the account is about.
    `select lower(p.author_handle) as author, c.name as topic, count(*)::int as posts
       from x_posts p join categories c on c.id = p.category_id
      where p.niche_id = $1 and p.labeled_at is not null and p.posted_at > now() - interval '90 days'
      group by 1, 2`,
    [nicheId],
  );
  const by = new Map<string, { topic: string; posts: number }[]>();
  for (const r of rows) by.set(r.author, [...(by.get(r.author) ?? []), { topic: r.topic, posts: r.posts }]);
  return new Map([...by].map(([author, counts]) => [author, accountNiche(counts)]));
}

/** By the handle in small letters. */
export function accountNiches(nicheId: number): Promise<Map<string, AccountNiche>> {
  const have = kept.get(nicheId);
  if (have && Date.now() - have.at < KEPT_MS) return have.niches;
  const niches = count(nicheId);
  kept.set(nicheId, { at: Date.now(), niches });
  niches.catch(() => kept.delete(nicheId));
  return niches;
}
