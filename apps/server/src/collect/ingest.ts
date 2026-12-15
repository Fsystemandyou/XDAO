import type { RawPost } from '@xdao/shared';
import { withTransaction } from '../db';

export interface IngestResult {
  /** Posts seen for the first time. */
  created: number;
  /** New view measurements stored. */
  measured: number;
}

/**
 * Stores what an agent read: each post once, the counters its feed showed, and a view
 * measurement when the page had a view count (X shows one only on a post's own page).
 * Measurements closer than five minutes apart are skipped, so two agents
 * reading the same post do not double the history.
 */
export async function ingestPosts(nicheId: number, accountId: number | null, posts: RawPost[]): Promise<IngestResult> {
  const result: IngestResult = { created: 0, measured: 0 };
  if (posts.length === 0) return result;

  await withTransaction(async (client) => {
    for (const post of posts) {
      // A post known only as a pasted link (a thread was asked for it) has no text yet: fill it in.
      const inserted = await client.query<{ fresh: boolean }>(
        `insert into x_posts (id, niche_id, author_handle, url, text, posted_at, collected_by)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (id) do update
               set text = excluded.text, author_handle = excluded.author_handle, url = excluded.url,
                   collected_by = coalesce(x_posts.collected_by, excluded.collected_by)
             where x_posts.text = '' and excluded.text <> ''
         returning (xmax = 0) as fresh`,
        [post.id, nicheId, post.authorHandle, post.url, post.text, post.postedAt, accountId],
      );
      if (inserted.rows[0]?.fresh) result.created++;

      // Feeds show likes, reposts and replies but no views; keep them on the post.
      if (post.likes !== null || post.reposts !== null || post.replies !== null) {
        await client.query(
          `update x_posts
              set feed_likes = coalesce($2::bigint, feed_likes),
                  feed_reposts = coalesce($3::bigint, feed_reposts),
                  feed_replies = coalesce($4::bigint, feed_replies),
                  feed_seen_at = now()
            where id = $1`,
          [post.id, post.likes, post.reposts, post.replies],
        );
      }

      if (post.views === null) continue;
      const measured = await client.query(
        `insert into post_metrics (post_id, views, likes, reposts, replies)
         select $1, $2::bigint, $3::bigint, $4::bigint, $5::bigint
          where exists (select 1 from x_posts where id = $1)
            and not exists (
              select 1 from post_metrics m
               where m.post_id = $1 and m.measured_at > now() - interval '5 minutes')`,
        [post.id, post.views, post.likes, post.reposts, post.replies],
      );
      result.measured += measured.rowCount ?? 0;
    }
  });
  return result;
}
