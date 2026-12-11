import {
  buildCard,
  countCategories,
  sortByViews,
  type CategoryTone,
  type FeedCard,
  type FeedResponse,
  type FeedRow,
  type NicheInfo,
  type Snapshot,
  type ThreadStatus,
} from '@xdao/shared';
import type { Db } from './db';

type NicheRow = {
  id: number;
  slug: string;
  name: string;
  min_views: string;
  window_hours: number;
}

export async function findNiche(db: Db, slug: string): Promise<(NicheInfo & { id: number }) | null> {
  const { rows } = await db.query<NicheRow>(
    'select id, slug, name, min_views, window_hours from niches where slug = $1',
    [slug],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    minViews: Number(row.min_views),
    windowHours: row.window_hours,
  };
}

type PostRow = {
  id: string;
  url: string;
  author_handle: string;
  text: string;
  posted_at: Date;
  involves_minor: boolean;
  labeled: boolean;
  hero_id: number | null;
  hero_name: string | null;
  descriptor: string | null;
  birth_year: number | null;
  has_wiki: boolean | null;
  image_url: string | null;
  category_slug: string | null;
  category_name: string | null;
  category_tone: CategoryTone | null;
  repeats: number;
  continuations: number;
  best_continuation_views: string | null;
  thread_status: ThreadStatus | null;
  thread_error: string | null;
  plot: string | null;
  shock_type: string | null;
  story_antagonist: string | null;
}

// Posts of the niche inside its time window whose latest view count passed the threshold.
const FEED_SQL = `
with latest as (
  select distinct on (post_id) post_id, views
  from post_metrics
  order by post_id, measured_at desc
)
select
  p.id, p.url, p.author_handle, p.text, p.posted_at, p.involves_minor,
  (p.labeled_at is not null) as labeled,
  h.id as hero_id, h.name as hero_name, h.descriptor, h.birth_year, h.has_wiki, h.image_url,
  c.slug as category_slug, c.name as category_name, c.tone as category_tone,
  (select count(*)::int from x_posts o
    where o.hero_id = p.hero_id and o.niche_id = p.niche_id and o.id <> p.id) as repeats,
  (select count(*)::int from threads t where t.source_post_id = p.id) as continuations,
  (select max(l2.views)
     from threads t
     join thread_posts tp on tp.thread_id = t.id
     join latest l2 on l2.post_id = tp.post_id
    where t.source_post_id = p.id) as best_continuation_views,
  st.thread_status, st.thread_error, st.plot, st.shock_type, st.story_antagonist
from x_posts p
join latest l on l.post_id = p.id
left join heroes h on h.id = p.hero_id
left join categories c on c.id = p.category_id
left join lateral (
  select t.status as thread_status, t.error as thread_error,
         a.plot, a.shock_type, a.antagonist as story_antagonist
    from threads t
    left join plot_analyses a on a.thread_id = t.id
   where t.source_post_id = p.id
   order by t.created_at desc, t.id desc
   limit 1) st on true
where p.niche_id = $1
  and p.origin = 'feed'
  and p.posted_at >= now() - make_interval(hours => $2::int)
  and l.views >= $3::bigint
`;

function toFeedRow(r: PostRow): FeedRow {
  return {
    postId: r.id,
    url: r.url,
    author: r.author_handle,
    text: r.text,
    postedAt: r.posted_at.toISOString(),
    involvesMinor: r.involves_minor,
    labeled: r.labeled,
    hero:
      r.hero_id !== null && r.hero_name !== null
        ? {
            id: r.hero_id,
            name: r.hero_name,
            descriptor: r.descriptor,
            birthYear: r.birth_year,
            hasWiki: r.has_wiki ?? false,
            imageUrl: r.image_url,
          }
        : null,
    category:
      r.category_slug !== null && r.category_name !== null
        ? { slug: r.category_slug, name: r.category_name, tone: r.category_tone ?? 'cool' }
        : null,
    repeats: r.repeats,
    continuations: r.continuations,
    bestContinuationViews: r.best_continuation_views === null ? null : Number(r.best_continuation_views),
    story: r.thread_status
      ? { threadStatus: r.thread_status, threadError: r.thread_error, plot: r.plot, shockType: r.shock_type, antagonist: r.story_antagonist }
      : null,
  };
}

async function loadSnapshots(db: Db, postIds: string[]): Promise<Map<string, Snapshot[]>> {
  const byPost = new Map<string, Snapshot[]>();
  if (postIds.length === 0) return byPost;

  const { rows } = await db.query<{ post_id: string; measured_at: Date; views: string }>(
    `select post_id, measured_at, views
       from post_metrics
      where post_id = any($1::text[])
      order by measured_at`,
    [postIds],
  );
  for (const r of rows) {
    const list = byPost.get(r.post_id) ?? [];
    list.push({ at: r.measured_at.toISOString(), views: Number(r.views) });
    byPost.set(r.post_id, list);
  }
  return byPost;
}

export async function loadFeed(db: Db, niche: NicheInfo & { id: number }): Promise<FeedResponse> {
  const posts = await db.query<PostRow>(FEED_SQL, [niche.id, niche.windowHours, niche.minViews]);
  const snapshots = await loadSnapshots(
    db,
    posts.rows.map((r) => r.id),
  );

  const cards: FeedCard[] = [];
  for (const row of posts.rows) {
    const card = buildCard(toFeedRow(row), snapshots.get(row.id) ?? []);
    if (card) cards.push(card);
  }

  const categories = await db.query<{ slug: string; name: string; tone: CategoryTone }>(
    'select slug, name, tone from categories where niche_id = $1 order by sort_order, id',
    [niche.id],
  );
  const ready = await db.query<{ n: number }>(
    `select count(*)::int as n from threads where niche_id = $1 and status in ('done', 'partial')`,
    [niche.id],
  );

  return {
    niche: { slug: niche.slug, name: niche.name, minViews: niche.minViews, windowHours: niche.windowHours },
    total: cards.length,
    readyThreads: ready.rows[0]?.n ?? 0,
    categories: countCategories(cards, categories.rows),
    cards: sortByViews(cards),
  };
}
