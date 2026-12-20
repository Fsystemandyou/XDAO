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
      // The same for a long post: a feed gives its beginning, its own page gives the rest.
      const inserted = await client.query<{ fresh: boolean }>(
        `insert into x_posts (id, niche_id, author_handle, url, text, posted_at, collected_by, text_cut)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (id) do update
               set text = excluded.text, text_cut = excluded.text_cut, label_attempts = 0, author_handle = excluded.author_handle, url = excluded.url,
                   collected_by = coalesce(x_posts.collected_by, excluded.collected_by)
             where excluded.text <> ''
               and (x_posts.text = '' or (x_posts.text_cut and not excluded.text_cut))
         returning (xmax = 0) as fresh`,
        [post.id, nicheId, post.authorHandle, post.url, post.text, post.postedAt, accountId, post.textCut ?? false],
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

      // A page may not have loaded the picture yet: never replace a known one with nothing.
      if (post.media) {
        await client.query('update x_posts set media_url = $2, media_kind = $3 where id = $1', [post.id, post.media.url, post.media.kind]);
      }

      if (post.videoS) await client.query('update x_posts set video_s = $2 where id = $1', [post.id, post.videoS]);

      if (post.views === null) continue;
      // The measurement time is the one given (an inbox file may carry an older reading); now() otherwise.
      const measured = await client.query(
        `insert into post_metrics (post_id, measured_at, views, likes, reposts, replies, quotes, bookmarks)
         select $1, coalesce($6::timestamptz, now()), $2::bigint, $3::bigint, $4::bigint, $5::bigint, $7::bigint, $8::bigint
          where exists (select 1 from x_posts where id = $1)
            and not exists (
              select 1 from post_metrics m
               where m.post_id = $1
                 and m.measured_at >  coalesce($6::timestamptz, now()) - interval '5 minutes'
                 and m.measured_at <  coalesce($6::timestamptz, now()) + interval '5 minutes')
            -- A feed rounds down ("1.2M" stands for anything up to 1.3M, "1M" for anything up to 1.1M): a count
            -- up to a tenth under an earlier one is not a fall in views. Views do not fall.
            and not exists (
              select 1 from post_metrics m
               where m.post_id = $1
                 and m.measured_at < coalesce($6::timestamptz, now())
                 and m.views > $2::bigint and m.views * 0.90 <= $2::bigint)
         on conflict (post_id, measured_at) do nothing`,
        [post.id, post.views, post.likes, post.reposts, post.replies, post.measuredAt ?? null, post.quotes ?? null, post.bookmarks ?? null],
      );
      result.measured += measured.rowCount ?? 0;
    }
  });
  return result;
}
