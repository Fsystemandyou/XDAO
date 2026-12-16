import { buildRetellPrompt, parseRetellings, retellJsonSchema, type LabelInput } from '@xdao/shared';
import { pool } from '../db';
import { generateJson, QuotaError } from '../llm';

/** Hits are retold together and not more often than this: one call for several posts spends less of the limit. */
const EVERY_MS = 15 * 60_000;
const BATCH = 12;
const MAX_BATCHES = 3;
const MAX_ATTEMPTS = 2;

const lastRun = new Map<number, number>();

/**
 * Writes the Russian retelling of hits that have none yet. Only for posts inside the feed window,
 * by their whole text, and not for posts marked as being about a minor: no thread can start from those.
 */
export async function retellHits(nicheId: number, now = Date.now()): Promise<{ retold: number; quotaHit: boolean }> {
  const result = { retold: 0, quotaHit: false };
  if (now - (lastRun.get(nicheId) ?? 0) < EVERY_MS) return result;

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const { rows } = await pool.query<{ id: string; author_handle: string; text: string }>(
      `select p.id, p.author_handle, p.text
         from x_posts p
         join niches n on n.id = p.niche_id
        where p.niche_id = $1 and p.origin = 'feed'
          and p.posted_at >= now() - make_interval(hours => n.window_hours)
          and p.retelling is null and p.retelling_attempts < $2
          and p.text <> '' and not p.text_cut
          and p.labeled_at is not null and not p.label_cut and not p.involves_minor
          and exists (select 1 from post_metrics m where m.post_id = p.id and m.views >= n.min_views)
        order by p.posted_at desc
        limit $3`,
      [nicheId, MAX_ATTEMPTS, BATCH],
    );
    if (rows.length === 0) break;
    lastRun.set(nicheId, now);

    const ids = rows.map((r) => r.id);
    const inputs: LabelInput[] = rows.map((r) => ({ postId: r.id, author: r.author_handle, text: r.text }));
    // Count the attempt first: a post that keeps breaking the call must not be retried forever.
    await pool.query('update x_posts set retelling_attempts = retelling_attempts + 1 where id = any($1::text[])', [ids]);
    try {
      const answer = await generateJson(buildRetellPrompt(inputs), retellJsonSchema(), 'retelling');
      for (const r of parseRetellings(answer.text, ids)) {
        await pool.query('update x_posts set retelling = $2 where id = $1', [r.postId, r.text]);
        result.retold++;
      }
    } catch (err) {
      if (!(err instanceof QuotaError)) throw err;
      // Not the posts' fault: give the attempt back and stop for now.
      await pool.query('update x_posts set retelling_attempts = greatest(retelling_attempts - 1, 0) where id = any($1::text[])', [ids]);
      result.quotaHit = true;
      break;
    }
    if (rows.length < BATCH) break;
  }
  return result;
}
