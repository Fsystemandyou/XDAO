import {
  blockReason,
  parsePostUrl,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type ThreadStatus,
} from '@xdao/shared';
import { withTransaction } from './db';

type KnownPost = {
  id: string;
  url: string;
  involves_minor: boolean;
  labeled: boolean;
}

/**
 * Records the requested threads with status "queued".
 * The worker that runs the pipeline (analysis, search, filters, clips) arrives in stage 4;
 * until then a queued thread stays queued.
 */
const blocked = (post: KnownPost) => blockReason({ labeled: post.labeled, involvesMinor: post.involves_minor });

export async function createThreads(nicheId: number, req: CreateThreadRequest): Promise<CreateThreadResponse> {
  const result: CreateThreadResponse = { threads: [], rejected: [] };

  await withTransaction(async (client) => {
    const findPost = async (id: string): Promise<KnownPost | null> => {
      const { rows } = await client.query<KnownPost>(
        'select id, url, involves_minor, (labeled_at is not null) as labeled from x_posts where id = $1 and niche_id = $2',
        [id, nicheId],
      );
      return rows[0] ?? null;
    };

    const insert = async (postId: string | null, url: string | null) => {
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
      if (known && blocked(known)) {
        result.rejected.push({ input, reason: blocked(known)! });
        continue;
      }
      await insert(known ? known.id : null, parsed.url);
    }
  });

  return result;
}
