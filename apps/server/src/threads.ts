import {
  blockReason,
  MINOR_BLOCK_REASON,
  parsePostUrl,
  postTimeFromId,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type ThreadStatus,
} from '@xdao/shared';
import { hasAgents } from './collect/tasks';
import { pool, withTransaction } from './db';

type KnownPost = {
  id: string;
  url: string;
  involves_minor: boolean;
  labeled: boolean;
  /** The whole text is stored, not just the beginning a feed shows. */
  has_text: boolean;
}

/**
 * Records the requested threads with status "queued"; the dispatcher picks them up.
 *
 * A thread can be asked for any post by its link. A post the agents have not read yet is
 * recorded as a bare link: the dispatcher reads it by that link, an agent may do it as well. The
 * thread waits in the queue until the post has its text and its labels.
 */
const blocked = (post: KnownPost) => blockReason({ labeled: post.labeled, involvesMinor: post.involves_minor });

export async function createThreads(nicheId: number, req: CreateThreadRequest): Promise<CreateThreadResponse> {
  const result: CreateThreadResponse = { threads: [], rejected: [] };
  /** Posts whose page an agent has to open before the thread can start. */
  const toRead: string[] = [];

  await withTransaction(async (client) => {
    // Requests for new threads take their turn, or two of them at once would both find no thread going for the post.
    // One lock for the niche and not one for each post: two lists of links in different order would wait for each other for ever.
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [`new-threads:${nicheId}`]);
    const findPost = async (id: string): Promise<KnownPost | null> => {
      const { rows } = await client.query<KnownPost>(
        `select id, url, involves_minor, (labeled_at is not null) as labeled, (text <> '' and not text_cut) as has_text
           from x_posts where id = $1`,
        [id],
      );
      return rows[0] ?? null;
    };

    const insert = async (postId: string | null, url: string | null) => {
      if (postId) {
        // A second press of the button, the same link pasted twice or two people at once: a thread costs money,
        // so while one is going for this post it is the answer.
        const going = await client.query<{ id: number; status: ThreadStatus }>(
          `select id, status from threads
            where niche_id = $1 and source_post_id = $2 and mode = $3 and status not in ('done', 'partial', 'failed')
            order by id desc limit 1`,
          [nicheId, postId, req.mode],
        );
        const same = going.rows[0];
        if (same) {
          if (!result.threads.some((t) => t.id === same.id)) result.threads.push({ id: same.id, sourcePostId: postId, sourceUrl: url, status: same.status });
          return;
        }
      }
      const { rows } = await client.query<{ id: number; status: ThreadStatus }>(
        `insert into threads (niche_id, source_post_id, source_url, mode)
         values ($1, $2, $3, $4)
         returning id, status`,
        [nicheId, postId, url, req.mode],
      );
      const row = rows[0]!;
      result.threads.push({ id: row.id, sourcePostId: postId, sourceUrl: url, status: row.status });
    };

    if (req.postId) {
      const post = await findPost(req.postId);
      if (!post) {
        result.rejected.push({ input: req.postId, reason: 'Пост не найден в этой нише.' });
      } else if (blocked(post)) {
        result.rejected.push({ input: req.postId, reason: blocked(post)! });
      } else {
        if (!post.has_text) toRead.push(post.id);
        await insert(post.id, post.url);
      }
    }

    for (const input of req.urls ?? []) {
      const parsed = parsePostUrl(input);
      if (!parsed) {
        result.rejected.push({ input, reason: 'Это не ссылка на пост X.' });
        continue;
      }
      // The pasted post may or may not be in the database yet.
      const known = await findPost(parsed.postId);
      if (known?.involves_minor) {
        result.rejected.push({ input, reason: MINOR_BLOCK_REASON });
        continue;
      }
      if (known && !known.has_text) {
        // It could not be read before; asked for again, it is tried again.
        await client.query('update x_posts set link_read_at = null, link_misses = 0 where id = $1', [known.id]);
      }
      if (!known) {
        // Keep the link as a post without text; the dispatcher fills it in.
        const postedAt = new Date(postTimeFromId(parsed.postId) ?? Date.now());
        await client.query(
          `insert into x_posts (id, niche_id, author_handle, url, text, posted_at)
           values ($1, $2, $3, $4, '', $5)
           on conflict (id) do nothing`,
          [parsed.postId, nicheId, parsed.handle, parsed.url, postedAt],
        );
      }
      if (!known || !known.has_text) toRead.push(parsed.postId);
      await insert(parsed.postId, parsed.url);
    }
  });

  if (toRead.length === 0 || !(await hasAgents(nicheId))) return result;
  // After the transaction, so that an agent never gets a task for a post it cannot see yet.
  for (const postId of toRead) {
    const open = await pool.query(
      `select 1 from collect_tasks
        where kind = 'remeasure' and status in ('queued', 'running') and $1 = any (post_ids) limit 1`,
      [postId],
    );
    if (open.rowCount) continue;
    await pool.query(`insert into collect_tasks (niche_id, kind, post_ids) values ($1, 'remeasure', $2::text[])`, [nicheId, [postId]]);
    await pool.query('update x_posts set views_tried_at = now() where id = $1', [postId]);
  }

  return result;
}
