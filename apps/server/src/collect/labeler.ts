import {
  buildLabelPrompt,
  labelJsonSchema,
  normalizeName,
  parseLabels,
  type CategoryTone,
  type LabelInput,
  type PostLabel,
} from '@xdao/shared';
import { pool, withTransaction } from '../db';
import { generateJson, QuotaError } from '../llm';
import { Blame, Suspects } from '../llm/blame';

const BATCH = 25;
const MAX_BATCHES_PER_TICK = 4;
const MAX_ATTEMPTS = 3;
const blame = Blame.of('label_posts');
// Each niche has its own: the ids of one niche match nothing in another, and would be cleared there every tick.
const suspected = new Map<number, Suspects>();

export interface LabelResult {
  labeled: number;
  /** True when the model's quota ran out: the caller should wait for the next tick. */
  quotaHit: boolean;
}

async function applyLabels(nicheId: number, labels: PostLabel[], cut: Set<string>): Promise<void> {
  await withTransaction(async (client) => {
    for (const label of labels) {
      let heroId: number | null = null;
      if (label.heroName) {
        const norm = normalizeName(label.heroName);
        // A post names its hero and nothing more. Where threads have found several people of that name, a post that
        // flew is most likely about the best known of them, not about the one who happened to be stored first.
        const hero = await client.query<{ id: number }>(
          `with existing as (
             select id from heroes where name_norm = $2 order by fame_score desc nulls last, id limit 1
           ), created as (
             insert into heroes (name, name_norm, descriptor)
             select $1, $2, $3 where not exists (select 1 from existing)
             returning id
           )
           select id from existing union all select id from created`,
          [label.heroName, norm, label.heroDescriptor],
        );
        heroId = hero.rows[0]?.id ?? null;
        if (heroId !== null && label.heroDescriptor) {
          await client.query('update heroes set descriptor = $2 where id = $1 and descriptor is null', [
            heroId,
            label.heroDescriptor,
          ]);
        }
      }
      await client.query(
        `update x_posts
            set hero_id = case when origin = 'own' then coalesce(hero_id, $2) else $2 end,
                category_id = (select id from categories where niche_id = $4 and slug = $3),
                involves_minor = $5,
                label_cut = $6,
                relabel = false,
                labeled_at = now()
          where id = $1`,
        [label.postId, heroId, label.categorySlug, nicheId, label.involvesMinor, cut.has(label.postId)],
      );
    }
  });
}

/**
 * Labels the newest unlabelled posts of a niche, a few batches at a time.
 *
 * A post labelled by its beginning is labelled once more when its whole text is known, but only
 * if it matters: it is a hit, or a thread waits for it.
 */
export async function labelPending(nicheId: number): Promise<LabelResult> {
  const result: LabelResult = { labeled: 0, quotaHit: false };
  if (blame.resting()) return result;
  const suspects = suspected.get(nicheId) ?? new Suspects();
  suspected.set(nicheId, suspects);

  const categories = await pool.query<{ slug: string; name: string; tone: CategoryTone }>(
    'select slug, name, tone from categories where niche_id = $1 order by sort_order, id',
    [nicheId],
  );
  if (categories.rows.length === 0) return result;

  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
    // After a batch answered with nothing, its halves are asked first: see Suspects.
    const only = suspects.next();
    const pending = await pool.query<{ id: string; author_handle: string; text: string; text_cut: boolean }>(
      `select id, author_handle, text, text_cut from x_posts p
        where niche_id = $1
          and (origin = 'feed' or (origin = 'own' and own_account_id is not null and posted_at > now() - interval '90 days') or exists (select 1 from threads t where t.source_post_id = p.id and t.status = 'queued'))
          and (labeled_at is null or relabel
               or (label_cut and not text_cut
                   and (exists (select 1 from post_metrics m
                                 where m.post_id = p.id
                                   and m.views >= (select min_views from niches where id = $1))
                        or exists (select 1 from threads t where t.source_post_id = p.id and t.status = 'queued'))))
          and text <> '' and label_attempts < $2
          and ($4::text[] is null or id = any($4::text[]))
        order by (labeled_at is null) desc, posted_at desc
        limit $3`,
      [nicheId, MAX_ATTEMPTS, BATCH, only],
    );
    if (pending.rows.length === 0) {
      if (!only) break;
      // Those under suspicion wait no more (given up on after their attempts, or labelled another way).
      suspects.clear();
      continue;
    }

    const inputs: LabelInput[] = pending.rows.map((r) => ({ postId: r.id, author: r.author_handle, text: r.text }));
    const ids = inputs.map((i) => i.postId);
    // Count the attempt first: a post that keeps breaking the call must not be retried forever.
    await pool.query('update x_posts set label_attempts = label_attempts + 1 where id = any($1::text[])', [ids]);

    try {
      const answer = await generateJson(
        buildLabelPrompt(inputs, categories.rows),
        labelJsonSchema(categories.rows),
        'label_posts',
      );
      const labels = parseLabels(answer.text, ids, categories.rows);
      blame.ok();
      if (labels.length === 0) {
        // The model answered, but with not one label (a refusal, cut-off JSON). Asked again at once it would be the
        // same posts and the same answer, three times within a minute. Half of this batch is asked on the next
        // tick, and the attempt counts only against a post that was asked about alone.
        const theirs = suspects.empty(ids);
        if (!theirs) await pool.query('update x_posts set label_attempts = greatest(label_attempts - 1, 0) where id = any($1::text[])', [ids]);
        console.error(`[метки] ИИ ответил, но ни одной метки в ответе не разобрать (постов в вопросе: ${ids.length})${theirs ? '' : '; дальше спрашиваю эту пачку по частям'}`);
        break;
      }
      suspects.answered(ids);
      await applyLabels(nicheId, labels, new Set(pending.rows.filter((r) => r.text_cut).map((r) => r.id)));
      result.labeled += labels.length;
      // Some posts were left out of the answer. Asked again at once they would be the same posts, and three such
      // passes within one minute would leave them unlabelled for good: they wait for the next tick.
      if (labels.length < ids.length) break;
    } catch (err) {
      const quota = err instanceof QuotaError;
      // Not the posts' fault, and neither is a model that is away: give the attempt back and stop for now.
      // A failure that counts is treated like an answer with nothing in it: the batch is asked again by halves, and
      // only a post asked about alone pays. One post that brings the call down does not take the others with it.
      const theirs = !quota && blame.failed() && suspects.broke(ids);
      if (!theirs) {
        await pool.query(
          'update x_posts set label_attempts = greatest(label_attempts - 1, 0) where id = any($1::text[])',
          [ids],
        );
      }
      if (quota) {
        result.quotaHit = true;
        break;
      }
      throw err;
    }
  }
  return result;
}
