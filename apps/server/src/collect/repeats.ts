/**
 * "Has this story been on X already?", looked for among the posts the panel has itself: those the collector brought
 * and those of the team's own accounts. Here only posts that name the hero are put beside him; whether they tell the
 * same story is then judged by a model (judgeMentions), so a mere mention covers nothing.
 */
import { normalizeName, X_CHECK_MAX_POSTS } from '@xdao/shared';
import { pool } from '../db';

/** What was looked through last time: nothing new in the base, nothing to do. */
const seen = new Map<number, string>();

/** Returns how many posts were put beside heroes. */
export async function noticeRepeats(nicheId: number): Promise<number> {
  const state = await pool.query<{ mark: string }>(
    `select concat_ws('/', (select max(first_seen_at) from x_posts where niche_id = $1), (select count(*) from x_posts where niche_id = $1 and text <> ''),
                           (select max(c.id) from candidates c join threads t on t.id = c.thread_id where t.niche_id = $1 and c.status = 'accepted')) as mark`,
    [nicheId],
  );
  const mark = state.rows[0]!.mark;
  if (seen.get(nicheId) === mark) return 0;

  const heroes = await pool.query<{ id: number; name: string; source_post_id: string | null; known: string[] }>(
    `select c.id, c.name, t.source_post_id, coalesce((select array_agg(m.post_id) from x_mentions m where m.candidate_id = c.id), '{}') as known
       from candidates c join threads t on t.id = c.thread_id
      where t.niche_id = $1 and c.status = 'accepted' and c.posted_at is null and c.hidden_at is null`,
    [nicheId],
  );
  const posts = await pool.query<{ id: string; author_handle: string; url: string; text: string; posted_at: Date; views: string | null; own: boolean }>(
    `select p.id, p.author_handle, p.url, p.text, p.posted_at, p.own_account_id is not null as own,
            (select m.views from post_metrics m where m.post_id = p.id order by m.measured_at desc limit 1) as views
       from x_posts p join niches n on n.id = p.niche_id
      where p.niche_id = $1 and p.text <> '' and p.posted_at > now() - make_interval(days => n.repeat_window_days)`,
    [nicheId],
  );
  // Our own first, then the biggest: no more than X_CHECK_MAX_POSTS are put beside one hero.
  const ready = posts.rows
    .map((p) => ({ ...p, plain: ` ${normalizeName(p.text)} `, n: Number(p.views ?? -1) }))
    .sort((a, b) => Number(b.own) - Number(a.own) || b.n - a.n);
  let put = 0;
  for (const h of heroes.rows) {
    const name = normalizeName(h.name);
    // One word ("Prince", "Future") is found in anybody's post.
    if (!name.includes(' ')) continue;
    let room = X_CHECK_MAX_POSTS - h.known.length;
    for (const p of ready) {
      if (room <= 0) break;
      if (p.id === h.source_post_id || h.known.includes(p.id) || !p.plain.includes(` ${name} `)) continue;
      const { rowCount } = await pool.query(
        `insert into x_mentions (candidate_id, post_id, author_handle, url, text, posted_at, views) values ($1, $2, $3, $4, $5, $6, $7::bigint) on conflict do nothing`,
        [h.id, p.id, p.author_handle, p.url, p.text, p.posted_at, p.views],
      );
      put += rowCount ?? 0;
      room--;
    }
  }
  seen.set(nicheId, mark);
  return put;
}
