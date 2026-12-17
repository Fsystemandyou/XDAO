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

const BATCH = 25;
const MAX_BATCHES_PER_TICK = 4;
const MAX_ATTEMPTS = 3;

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
        // One hero row per normalised name; created on first sight.
        const hero = await client.query<{ id: number }>(
          `with existing as (
             select id from heroes where name_norm = $2 order by id limit 1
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
            set hero_id = $2,
                category_id = (select id from categories where niche_id = $4 and slug = $3),
                involves_minor = $5,
                label_cut = $6,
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

  const categories = await pool.query<{ slug: string; name: string; tone: CategoryTone }>(
    'select slug, name, tone from categories where niche_id = $1 order by sort_order, id',
    [nicheId],
  );
  if (categories.rows.length === 0) return result;

  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
    const pending = await pool.query<{ id: string; author_handle: string; text: string; text_cut: boolean }>(
      `select id, author_handle, text, text_cut from x_posts p
        where niche_id = $1
          and (origin = 'feed' or exists (select 1 from threads t where t.source_post_id = p.id and t.status = 'queued'))
          and (labeled_at is null
               or (label_cut and not text_cut
                   and (exists (select 1 from post_metrics m
                                 where m.post_id = p.id
                                   and m.views >= (select min_views from niches where id = $1))
                        or exists (select 1 from threads t where t.source_post_id = p.id and t.status = 'queued'))))
          and text <> '' and label_attempts < $2
        order by posted_at desc
        limit $3`,
      [nicheId, MAX_ATTEMPTS, BATCH],
    );
    if (pending.rows.length === 0) break;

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
      await applyLabels(nicheId, labels, new Set(pending.rows.filter((r) => r.text_cut).map((r) => r.id)));
      result.labeled += labels.length;
    } catch (err) {
      if (err instanceof QuotaError) {
        // Not the posts' fault: give the attempt back and stop for now.
        await pool.query(
          'update x_posts set label_attempts = greatest(label_attempts - 1, 0) where id = any($1::text[])',
          [ids],
        );
        result.quotaHit = true;
        break;
      }
      throw err;
    }
  }
  return result;
}
