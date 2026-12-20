import { buildRetellPrompt, parseRetellings, retellJsonSchema, type LabelInput } from '@xdao/shared';
import { pool } from '../db';
import { generateJson, QuotaError } from '../llm';
import { Blame, Suspects } from '../llm/blame';

/** Hits are retold together and not more often than this: one call for several posts spends less of the limit. */
const EVERY_MS = 15 * 60_000;
const BATCH = 12;
const MAX_BATCHES = 3;
const MAX_ATTEMPTS = 2;

const lastRun = new Map<number, number>();
const blame = Blame.of('retelling');
// Each niche has its own: the ids of one niche match nothing in another, and would be cleared there every tick.
const suspected = new Map<number, Suspects>();

/**
 * Writes the Russian retelling of hits that have none yet. Only for posts inside the feed window,
 * by their whole text, and not for posts marked as being about a minor: no thread can start from those.
 */
export async function retellHits(nicheId: number, now = Date.now()): Promise<{ retold: number; quotaHit: boolean }> {
  const result = { retold: 0, quotaHit: false };
  // While the models are away nothing is asked: the halves below would otherwise use up in minutes the patience
  // meant for an hour.
  if (blame.resting()) return result;
  const suspects = suspected.get(nicheId) ?? new Suspects();
  suspected.set(nicheId, suspects);
  // A batch being asked again by halves does not wait a quarter of an hour between the halves, and neither does
  // the post found that way: the rest of the niche stands behind it.
  const halving = suspects.next() !== null;
  if (!halving && now - (lastRun.get(nicheId) ?? 0) < EVERY_MS) return result;

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    // After a batch answered with nothing, its halves are asked first: see Suspects.
    const only = suspects.next();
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
          and ($4::text[] is null or p.id = any($4::text[]))
        order by p.posted_at desc
        limit $3`,
      [nicheId, MAX_ATTEMPTS, BATCH, only],
    );
    if (rows.length === 0) {
      if (!only) break;
      suspects.clear();
      continue;
    }
    lastRun.set(nicheId, now);

    const ids = rows.map((r) => r.id);
    const inputs: LabelInput[] = rows.map((r) => ({ postId: r.id, author: r.author_handle, text: r.text }));
    // Count the attempt first: a post that keeps breaking the call must not be retried forever.
    await pool.query('update x_posts set retelling_attempts = retelling_attempts + 1 where id = any($1::text[])', [ids]);
    try {
      const answer = await generateJson(buildRetellPrompt(inputs), retellJsonSchema(), 'retelling');
      const told = parseRetellings(answer.text, ids);
      blame.ok();
      if (told.length === 0) {
        // Answered, but with nothing: half of this batch is asked next, and only a post asked about alone pays.
        const theirs = suspects.empty(ids);
        if (!theirs) await pool.query('update x_posts set retelling_attempts = greatest(retelling_attempts - 1, 0) where id = any($1::text[])', [ids]);
        console.error(`[пересказ] ИИ ответил, но ни одного пересказа в ответе не разобрать (постов в вопросе: ${ids.length})${theirs ? '' : '; дальше спрашиваю эту пачку по частям'}`);
        break;
      }
      suspects.answered(ids);
      for (const r of told) {
        await pool.query('update x_posts set retelling = $2 where id = $1', [r.postId, r.text]);
        result.retold++;
      }
      // The posts left out wait for the next run: asked again at once, they would use up both their attempts in a minute.
      if (told.length < ids.length) break;
    } catch (err) {
      const quota = err instanceof QuotaError;
      // Not the posts' fault, and neither is a model that is away: give the attempt back and stop for now.
      // A failure that counts is treated like an answer with nothing in it: asked again by halves, one post pays.
      const counts = !quota && blame.failed();
      const theirs = counts && suspects.broke(ids);
      // Forgiven: the models are away, and the halves must not hurry into that.
      if (!quota && !counts) suspects.clear();
      if (!theirs) await pool.query('update x_posts set retelling_attempts = greatest(retelling_attempts - 1, 0) where id = any($1::text[])', [ids]);
      if (!quota) throw err;
      result.quotaHit = true;
      break;
    }
    if (!only && rows.length < BATCH) break;
  }
  return result;
}
