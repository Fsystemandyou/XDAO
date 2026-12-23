/** The "Посты" section: every hero whose post is written, from all threads of the niche. */
import { gainOver, parsePostUrl, postTimeFromId, tempoPerHour, type CategoryInfo, type CategoryTone, type OwnPost, type PostDraft, type PostTopic } from '@xdao/shared';
import { pool, withTransaction } from '../db';
import { loadSnapshots } from '../feed';
import { queryCandidates, toCandidate, type CandidateRow } from './results';

const LIMIT = 200;

/** Drafts first, newest on top; then what is already posted, latest on top. Heroes put away before anything was written are here too, or nobody could take them back. */
export async function listDrafts(nicheId: number): Promise<PostDraft[]> {
  const rows = await queryCandidates(
    `t.niche_id = $1 and c.status = 'accepted' and (c.post_text is not null or c.hidden_at is not null)`,
    `(c.posted_at is null) desc, c.posted_at desc, c.written_at desc nulls last, c.thread_id desc, c.fame_score desc nulls last, c.id limit ${LIMIT}`,
    [nicheId],
  );
  return toDrafts(rows);
}

/** Heroes with a cut clip that nobody has written about yet. */
export async function listToWrite(nicheId: number): Promise<PostDraft[]> {
  return toDrafts(
    await queryCandidates(
      `t.niche_id = $1 and c.status = 'accepted' and c.post_text is null and c.hidden_at is null and c.posted_at is null
         and exists (select 1 from clips x where x.candidate_id = c.id and x.verdict = 'ok' and x.file_state = 'ready')`,
      `c.thread_id desc, c.fame_score desc nulls last, c.id limit ${LIMIT}`,
      [nicheId],
    ),
  );
}

/** Heroes without a clip whose videos are known: the operator records the stretch himself. Those with a ready text first. */
export async function listToRecord(nicheId: number): Promise<PostDraft[]> {
  const rows = await queryCandidates(
    `t.niche_id = $1 and c.status = 'accepted' and c.hidden_at is null and c.posted_at is null
       and (jsonb_array_length(coalesce(c.found_videos->'videos', '[]'::jsonb)) > 0 or exists (select 1 from clips y where y.candidate_id = c.id and y.verdict = 'ok' and y.file_state = 'error'))
       and not exists (select 1 from clips x where x.candidate_id = c.id and x.verdict = 'ok' and x.file_state = 'ready')`,
    `(c.post_text is not null) desc, c.thread_id desc, c.fame_score desc nulls last, c.id limit ${LIMIT}`,
    [nicheId],
  );
  return (await toDrafts(rows)).filter((p) => p.hero.videos.length > 0 || p.hero.clip);
}

/** How many heroes are still without a clip and without a single link to a video. */
export async function countWithoutLinks(nicheId: number): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from candidates c join threads t on t.id = c.thread_id
      where t.niche_id = $1 and c.status = 'accepted' and c.hidden_at is null and c.posted_at is null and c.clip_state <> 'found' and c.found_videos is null`,
    [nicheId],
  );
  return rows[0]?.n ?? 0;
}

async function toDrafts(rows: CandidateRow[]): Promise<PostDraft[]> {
  const threadIds = [...new Set(rows.map((r) => r.thread_id))];
  const [topics, categories, own] = await Promise.all([loadTopics(threadIds), loadCategories(threadIds), loadOwn(rows.map((r) => r.id))]);
  return rows.map((r) => ({
    threadId: r.thread_id,
    plot: r.plot,
    createdAt: (r.written_at ?? r.created_at).toISOString(),
    category: categories.get(r.thread_id) ?? null,
    hidden: r.hidden_at !== null,
    topic: topics.get(r.thread_id) ?? null,
    own: own.get(r.id) ?? null,
    hero: toCandidate(r),
  }));
}

/** The source posts of the threads with their latest views and pace. */
async function loadTopics(threadIds: number[]): Promise<Map<number, PostTopic>> {
  const { rows } = await pool.query<{ thread_id: number; post_id: string; url: string; author_handle: string }>(
    `select t.id as thread_id, p.id as post_id, p.url, p.author_handle
       from threads t join x_posts p on p.id = t.source_post_id
      where t.id = any ($1::int[])`,
    [threadIds],
  );
  const snapshots = await loadSnapshots(pool, [...new Set(rows.map((r) => r.post_id))]);
  const topics = new Map<number, PostTopic>();
  for (const r of rows) {
    const known = snapshots.get(r.post_id) ?? [];
    const last = known.at(-1);
    if (last) topics.set(r.thread_id, { url: r.url, author: r.author_handle, views: last.views, tempoPerHour: tempoPerHour(known), gain: gainOver(known), measuredAt: last.at });
  }
  return topics;
}

/** The topic of the hit each thread was started from: the panel's filters in "Посты" go by it. */
async function loadCategories(threadIds: number[]): Promise<Map<number, CategoryInfo>> {
  const { rows } = await pool.query<{ thread_id: number; slug: string; name: string; tone: CategoryTone }>(
    `select t.id as thread_id, c.slug, c.name, c.tone
       from threads t join x_posts p on p.id = t.source_post_id join categories c on c.id = p.category_id
      where t.id = any ($1::int[])`,
    [threadIds],
  );
  return new Map(rows.map((r) => [r.thread_id, { slug: r.slug, name: r.name, tone: r.tone }]));
}

/** The published posts of these heroes with their latest views. */
async function loadOwn(candidateIds: number[]): Promise<Map<number, OwnPost>> {
  const { rows } = await pool.query<{ candidate_id: number; post_id: string; url: string; author_handle: string; found: boolean }>(
    `select c.id as candidate_id, p.id as post_id, p.url, p.author_handle, c.posted_found as found
       from candidates c join x_posts p on p.id = c.posted_post_id where c.id = any ($1::int[])`,
    [candidateIds],
  );
  const snapshots = await loadSnapshots(pool, rows.map((r) => r.post_id));
  return new Map(
    rows.map((r) => {
      const known = snapshots.get(r.post_id) ?? [];
      const last = known.at(-1);
      return [r.candidate_id, { url: r.url, author: r.author_handle, views: last?.views ?? null, tempoPerHour: tempoPerHour(known), gain: gainOver(known), measuredAt: last?.at ?? null, found: r.found }];
    }),
  );
}

/** Puts a draft away or takes it back. Nothing is deleted. */
export async function setHidden(candidateId: number, hidden: boolean): Promise<boolean> {
  const res = await pool.query(`update candidates set hidden_at = case when $2 then coalesce(hidden_at, now()) else null end where id = $1 and status = 'accepted'`, [candidateId, hidden]);
  return (res.rowCount ?? 0) > 0;
}

/**
 * Marks a draft as posted or takes the mark back. With the link of the published post its views are
 * read from then on (collect/bylink.ts). Null on success, otherwise what to tell the operator.
 * Given the id of a stored post instead, it is the panel that has recognised it (ours/link.ts).
 */
export async function setPosted(candidateId: number, posted: boolean, by: string | null | { found: string; at: Date } = null): Promise<string | null> {
  const found = typeof by === 'object' ? by : null;
  const url = found ? (await pool.query<{ url: string }>('select url from x_posts where id = $1', [found.found])).rows[0]?.url : by;
  const link = typeof url === 'string' && url ? parsePostUrl(url) : null;
  if (url && !link) return 'Это не ссылка на пост X. Нужна ссылка вида x.com/имя/status/число.';
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ thread_id: number; niche_id: number; hero_id: number | null; posted_post_id: string | null; source_post_id: string | null }>(
      `select c.thread_id, t.niche_id, c.hero_id, c.posted_post_id, t.source_post_id
         from candidates c join threads t on t.id = c.thread_id where c.id = $1 and c.status = 'accepted' for update of c`,
      [candidateId],
    );
    const hero = rows[0];
    if (!hero) return 'Пост не найден.';
    // The operator was quicker.
    if (found && hero.posted_post_id) return null;
    if (link && link.postId === hero.source_post_id) return 'Это ссылка на исходный залёт, а нужна ссылка на ваш пост.';
    if (link) {
      const taken = await client.query<{ name: string }>('select name from candidates where posted_post_id = $1 and id <> $2 limit 1', [link.postId, candidateId]);
      if (taken.rows[0]) return `Эта ссылка уже стоит у героя «${taken.rows[0].name}».`;
    }

    if (hero.posted_post_id && (!posted || (link && link.postId !== hero.posted_post_id))) {
      await client.query('delete from thread_posts where thread_id = $1 and post_id = $2', [hero.thread_id, hero.posted_post_id]);
      await client.query('update candidates set posted_post_id = null, posted_found = false, not_posts = array_append(not_posts, posted_post_id) where id = $1', [candidateId]);
      await client.query(`update x_posts set origin = coalesce(origin_before, 'feed'), origin_before = null where id = $1 and origin = 'own' and own_account_id is null`, [hero.posted_post_id]);
    }
    if (posted && link) {
      // The collector may have brought the team's own post already: from now on it is not somebody else's hit.
      await client.query(
        `insert into x_posts (id, niche_id, origin, author_handle, url, text, posted_at, hero_id)
         values ($1, $2, 'own', $3, $4, '', $5, $6)
         on conflict (id) do update set origin_before = case when x_posts.origin = 'own' then x_posts.origin_before else x_posts.origin end, origin = 'own', hero_id = coalesce(x_posts.hero_id, excluded.hero_id)`,
        [link.postId, hero.niche_id, link.handle, link.url, new Date(postTimeFromId(link.postId) ?? Date.now()), hero.hero_id],
      );
      await client.query('insert into thread_posts (thread_id, post_id) values ($1, $2) on conflict do nothing', [hero.thread_id, link.postId]);
      await client.query('update candidates set posted_post_id = $2, posted_found = $3, not_posts = array_remove(not_posts, $2) where id = $1', [candidateId, link.postId, found !== null]);
    }
    // A second click must not move the date of the first one.
    await client.query('update candidates set posted_at = case when $2 then coalesce(posted_at, $3::timestamptz, now()) else null end where id = $1', [candidateId, posted, found?.at ?? null]);
    return null;
  });
}
