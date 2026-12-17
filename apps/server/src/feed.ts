import {
  buildCard,
  buildFreshCard,
  collectStalled,
  countCategories,
  sortByViews,
  type CategoryTone,
  type FeedCard,
  type FeedResponse,
  type FeedRow,
  type FreshResponse,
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

/** The dispatcher holds this lock for as long as it works, see worker.ts. */
export const DISPATCHER_LOCK = 7411001;

/** Whether the dispatcher is running now. */
export async function dispatcherWorks(db: Db): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from pg_locks where locktype = 'advisory' and classid = 0 and objid = $1::bigint::oid and granted limit 1`, [DISPATCHER_LOCK]);
  return Boolean(rowCount);
}

/** What makes a post a hit. Applies to what is already collected as well. */
export async function saveRules(db: Db, nicheId: number, rules: { minViews: number; windowHours: number }): Promise<void> {
  await db.query('update niches set min_views = $2, window_hours = $3 where id = $1', [nicheId, rules.minViews, rules.windowHours]);
}

const DISPATCHER_OFF =
  'Диспетчер не работает: посты не принимаются, нити не идут, тексты не пишутся. Обычно он поднимается сам за минуту-две. Если нет, перезапустите на сервере задачу «XDAO dispatcher».';

type PostRow = {
  id: string;
  url: string;
  author_handle: string;
  text: string;
  text_cut: boolean;
  retelling: string | null;
  posted_at: Date;
  first_seen_at: Date;
  media_url: string | null;
  media_kind: 'image' | 'video' | null;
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
  thread_id: number | null;
  thread_status: ThreadStatus | null;
  thread_error: string | null;
  plot: string | null;
  shock_type: string | null;
  story_antagonist: string | null;
  story_heroes: number | null;
  story_writing: number | null;
  story_written: number | null;
  story_posted: number | null;
}

// A post with everything its card shows. The latest view count is null for a post that was never measured.
const CARD_SQL = `
with latest as (
  select distinct on (post_id) post_id, views
  from post_metrics
  order by post_id, measured_at desc
)
select
  p.id, p.url, p.author_handle, p.text, p.text_cut, p.retelling, p.posted_at, p.first_seen_at, p.media_url, p.media_kind, p.involves_minor,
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
  st.thread_id, st.thread_status, st.thread_error, st.plot, st.shock_type, st.story_antagonist,
  st.story_heroes, st.story_writing, st.story_written, st.story_posted
from x_posts p
left join latest l on l.post_id = p.id
left join heroes h on h.id = p.hero_id
left join categories c on c.id = p.category_id
left join lateral (
  select t.id as thread_id, t.status as thread_status, t.error as thread_error,
         a.plot, a.shock_type, a.antagonist as story_antagonist,
         (select count(*)::int from candidates k where k.thread_id = t.id and k.status = 'accepted') as story_heroes,
         (select count(*)::int from candidates k where k.thread_id = t.id and exists (
            select 1 from post_jobs j where j.candidate_id = k.id and j.kind = 'write' and j.state in ('queued', 'running'))) as story_writing,
         (select count(*)::int from candidates k where k.thread_id = t.id and k.post_text is not null) as story_written,
         (select count(*)::int from candidates k where k.thread_id = t.id and k.posted_at is not null) as story_posted
    from threads t
    left join plot_analyses a on a.thread_id = t.id
   where t.source_post_id = p.id
   order by t.created_at desc, t.id desc
   limit 1) st on true
where p.niche_id = $1
  and p.origin = 'feed'
`;

// Posts of the niche inside its time window whose latest view count passed the threshold.
const FEED_SQL = `${CARD_SQL}
  and p.posted_at >= now() - make_interval(hours => $2::int)
  and l.views >= $3::bigint
`;

/** How long a received post stays in the "новые" tab, and how many are shown at most. */
const FRESH_HOURS = 24;
const FRESH_LIMIT = 200;

// Everything received lately, whatever its views. A post known only as a pasted link has no text yet.
const FRESH_WHERE = `p.text <> '' and p.first_seen_at >= now() - make_interval(hours => $2::int)`;
const FRESH_SQL = `${CARD_SQL}
  and ${FRESH_WHERE}
order by p.first_seen_at desc, p.posted_at desc
limit $3
`;

function toFeedRow(r: PostRow): FeedRow {
  return {
    postId: r.id,
    url: r.url,
    author: r.author_handle,
    text: r.text_cut ? `${r.text}…` : r.text,
    retelling: r.retelling,
    postedAt: r.posted_at.toISOString(),
    media: r.media_url && r.media_kind ? { url: r.media_url, kind: r.media_kind } : null,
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
    story: r.thread_id !== null && r.thread_status
      ? { threadId: r.thread_id, threadStatus: r.thread_status, threadError: r.thread_error, plot: r.plot, shockType: r.shock_type, antagonist: r.story_antagonist,
          heroes: r.story_heroes ?? 0, writing: r.story_writing ?? 0, written: r.story_written ?? 0, posted: r.story_posted ?? 0 }
      : null,
  };
}

export async function loadSnapshots(db: Db, postIds: string[]): Promise<Map<string, Snapshot[]>> {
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

/** Posts received in the last day, the last received first. */
export async function loadFresh(db: Db, niche: NicheInfo & { id: number }): Promise<FreshResponse> {
  const posts = await db.query<PostRow>(FRESH_SQL, [niche.id, FRESH_HOURS, FRESH_LIMIT]);
  const total = await db.query<{ n: number }>(
    `select count(*)::int as n from x_posts p where p.niche_id = $1 and p.origin = 'feed' and ${FRESH_WHERE}`,
    [niche.id, FRESH_HOURS],
  );
  const snapshots = await loadSnapshots(
    db,
    posts.rows.map((r) => r.id),
  );
  const now = new Date();
  return {
    niche: { slug: niche.slug, name: niche.name, minViews: niche.minViews, windowHours: niche.windowHours },
    hours: FRESH_HOURS,
    total: total.rows[0]?.n ?? 0,
    cards: posts.rows.map((r) => buildFreshCard(toFeedRow(r), snapshots.get(r.id) ?? [], r.first_seen_at.toISOString(), niche, now)),
  };
}

export async function loadFeed(db: Db, niche: NicheInfo & { id: number }): Promise<FeedResponse> {
  const posts = await db.query<PostRow>(FEED_SQL, [niche.id, niche.windowHours, niche.minViews]);
  const snapshots = await loadSnapshots(
    db,
    posts.rows.map((r) => r.id),
  );

  const cards: FeedCard[] = [];
  for (const row of posts.rows) {
    const card = buildCard(toFeedRow(row), snapshots.get(row.id) ?? [], niche.minViews);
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

  const todo = await db.query<{ ready: number; to_check: number; no_clip: number; to_write: number }>(
    `select (count(*) filter (where c.post_text is not null and k.ready and k.clean))::int as ready,
            (count(*) filter (where c.post_text is not null and k.ready and not k.clean))::int as to_check,
            (count(*) filter (where c.post_text is not null and not k.ready))::int as no_clip,
            (count(*) filter (where c.post_text is null and k.ready))::int as to_write
       from candidates c
       join threads t on t.id = c.thread_id
       cross join lateral (select exists (
         select 1 from clips x where x.candidate_id = c.id and x.verdict = 'ok' and x.file_state = 'ready') as ready,
         (c.post_checked and c.post_remarks = '[]'::jsonb) as clean) k
      where t.niche_id = $1 and c.status = 'accepted' and c.posted_at is null and c.hidden_at is null`,
    [niche.id],
  );

  const agents = await db.query<{ active: number; seen_at: Date | null; data_at: Date | null }>(
    `select (count(*) filter (where status = 'active'))::int as active,
            max(last_seen_at) filter (where status = 'active') as seen_at,
            -- The collector's last file: counts read by link go on without it and would hide that it has stopped.
            coalesce((select max(received_at) from inbox_files where posts > 0),
                     (select max(m.measured_at) from post_metrics m join x_posts p on p.id = m.post_id where p.niche_id = $1)) as data_at
       from accounts where niche_id = $1`,
    [niche.id],
  );
  const a = agents.rows[0];

  return {
    niche: { slug: niche.slug, name: niche.name, minViews: niche.minViews, windowHours: niche.windowHours },
    stalled: !(await dispatcherWorks(db)) ? DISPATCHER_OFF : collectStalled({ active: a?.active ?? 0, seenAt: a?.seen_at?.toISOString() ?? null, dataAt: a?.data_at?.toISOString() ?? null }, new Date()),
    todo: { ready: todo.rows[0]?.ready ?? 0, toCheck: todo.rows[0]?.to_check ?? 0, noClip: todo.rows[0]?.no_clip ?? 0, toWrite: todo.rows[0]?.to_write ?? 0 },
    total: cards.length,
    readyThreads: ready.rows[0]?.n ?? 0,
    categories: countCategories(cards, categories.rows),
    cards: sortByViews(cards),
  };
}
