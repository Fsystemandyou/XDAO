/**
 * Fills an empty database with the demo niche: invented heroes and posts.
 *   npm run seed            - only if the database has no niches
 *   npm run seed -- --reset - wipes all X DAO tables first
 */
import {
  DEMO_CATEGORIES,
  DEMO_NICHE,
  DEMO_POSTS,
  demoSnapshots,
  normalizeName,
} from '@xdao/shared';
import { pool, withTransaction } from './db';
import { migrate } from './migrate';

const HOUR_MS = 3_600_000;
const reset = process.argv.includes('--reset');

async function seed(): Promise<string> {
  await migrate();

  const existing = await pool.query<{ n: number }>('select count(*)::int as n from niches');
  if ((existing.rows[0]?.n ?? 0) > 0 && !reset) {
    return 'В базе уже есть данные, ничего не менял. Для перезаписи: npm run seed -- --reset';
  }

  const now = new Date();
  await withTransaction(async (c) => {
    if (reset) {
      await c.query(`truncate niches, categories, accounts, sources, heroes, x_posts, post_metrics,
        threads, plot_analyses, candidates, candidate_sources, clips, thread_posts, llm_calls
        restart identity cascade`);
    }

    const niche = await c.query<{ id: number }>(
      `insert into niches (slug, name, min_views, window_hours) values ($1, $2, $3, $4) returning id`,
      [DEMO_NICHE.slug, DEMO_NICHE.name, DEMO_NICHE.minViews, DEMO_NICHE.windowHours],
    );
    const nicheId = niche.rows[0]!.id;

    const categoryIds = new Map<string, number>();
    for (const [i, cat] of DEMO_CATEGORIES.entries()) {
      const r = await c.query<{ id: number }>(
        `insert into categories (niche_id, slug, name, tone, sort_order) values ($1, $2, $3, $4, $5) returning id`,
        [nicheId, cat.slug, cat.name, cat.tone, i],
      );
      categoryIds.set(cat.slug, r.rows[0]!.id);
    }

    await c.query(
      `insert into accounts (niche_id, handle, status, note) values
         ($1, 'demo_agent_1', 'logged_out', 'Демо-запись. Замените своим аккаунтом.'),
         ($1, 'demo_agent_2', 'paused', 'Демо-запись. Замените своим аккаунтом.')`,
      [nicheId],
    );

    for (const post of DEMO_POSTS) {
      let heroId: number | null = null;
      if (post.hero) {
        const h = await c.query<{ id: number }>(
          `insert into heroes (name, name_norm, descriptor, birth_year, has_wiki, enriched_at)
           values ($1, $2, $3, $4, $5, now()) returning id`,
          [post.hero.name, normalizeName(post.hero.name), post.hero.descriptor, post.hero.birthYear, post.hero.hasWiki],
        );
        heroId = h.rows[0]!.id;
      }

      const url = `https://x.com/${post.author}/status/${post.id}`;
      await c.query(
        `insert into x_posts (id, niche_id, origin, author_handle, url, text, posted_at, hero_id, category_id, involves_minor, labeled_at)
         values ($1, $2, 'feed', $3, $4, $5, $6, $7, $8, $9, now())`,
        [
          post.id,
          nicheId,
          post.author,
          url,
          post.text,
          new Date(now.getTime() - post.hoursAgo * HOUR_MS),
          heroId,
          categoryIds.get(post.category) ?? null,
          post.involvesMinor ?? false,
        ],
      );
      for (const snap of demoSnapshots(post, now)) {
        await c.query('insert into post_metrics (post_id, measured_at, views) values ($1, $2, $3)', [
          post.id,
          snap.at,
          snap.views,
        ]);
      }

      // Older niche posts about the same hero: these become "повторов N".
      for (let i = 0; i < (post.repeats ?? 0); i++) {
        const oldId = `${post.id.slice(0, -3)}9${i}${post.id.slice(-1)}`;
        const postedAt = new Date(now.getTime() - (5 + i * 4) * 24 * HOUR_MS);
        await c.query(
          `insert into x_posts (id, niche_id, origin, author_handle, url, text, posted_at, hero_id, category_id)
           values ($1, $2, 'feed', 'demo_niche_acct', $3, $4, $5, $6, $7)`,
          [
            oldId,
            nicheId,
            `https://x.com/demo_niche_acct/status/${oldId}`,
            `Earlier post about ${post.hero?.name ?? 'the same person'}.`,
            postedAt,
            heroId,
            categoryIds.get(post.category) ?? null,
          ],
        );
        await c.query('insert into post_metrics (post_id, measured_at, views) values ($1, $2, $3)', [
          oldId,
          postedAt,
          120_000,
        ]);
      }

      // A finished thread with one published post: "продолжений 1 · лучшее X".
      if (post.bestContinuation) {
        const t = await c.query<{ id: number }>(
          `insert into threads (niche_id, source_post_id, source_url, status, round, started_at, finished_at)
           values ($1, $2, $3, 'done', 1, $4, $5) returning id`,
          [nicheId, post.id, url, new Date(now.getTime() - 6 * HOUR_MS), new Date(now.getTime() - 5.5 * HOUR_MS)],
        );
        const ownId = `${post.id.slice(0, -3)}8${post.id.slice(-2)}`;
        await c.query(
          `insert into x_posts (id, niche_id, origin, author_handle, url, text, posted_at)
           values ($1, $2, 'own', 'demo_own_acct', $3, 'Demo post published from a thread.', $4)`,
          [ownId, nicheId, `https://x.com/demo_own_acct/status/${ownId}`, new Date(now.getTime() - 5 * HOUR_MS)],
        );
        await c.query('insert into post_metrics (post_id, measured_at, views) values ($1, $2, $3)', [
          ownId,
          now,
          post.bestContinuation,
        ]);
        await c.query('insert into thread_posts (thread_id, post_id) values ($1, $2)', [t.rows[0]!.id, ownId]);
      }
    }
  });

  return `Демо-ниша «${DEMO_NICHE.name}» создана: ${DEMO_POSTS.length} залётов.`;
}

seed()
  .then((message) => console.log(message))
  .catch((err) => {
    console.error('Не удалось заполнить базу:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
