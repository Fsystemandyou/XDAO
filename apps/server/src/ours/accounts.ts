/** What the "Аккаунты" tab shows and does: the list of the team's own accounts, their posts and how they grow. */
import {
  addUp,
  buildPicture,
  dayOf,
  dayStartIn,
  dayStarts,
  growthBars,
  hourStarts,
  localDate,
  postsBetween,
  yesterdayStartIn,
  followerGain,
  growthOfAll,
  judge,
  MEASURES,
  nicheMark,
  ownState,
  parseHandle,
  POST_STYLES,
  risingOf,
  tempoOf,
  usualViews,
  verdictOf,
  type AccountGrowth,
  type AnalysisState,
  type GrowthPoint,
  type Measure,
  type OwnAccount,
  type OwnAccountResponse,
  type AccountPost,
  type PicturePost,
  type Reading,
  type RisingPost,
} from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { accountNiches } from '../collect/niches';

/** Posts older than this are kept in the database but not shown. */
const SHOWN_DAYS = 90;
const HOUR_MS = 3_600_000;

type AccountRow = {
  id: number;
  niche_id: number;
  handle: string;
  name: string | null;
  avatar_url: string | null;
  state: 'new' | 'active' | 'closed' | 'missing';
  trouble: string | null;
  added_at: Date;
  read_at: Date | null;
};

type PostRow = {
  id: string;
  own_account_id: number;
  url: string;
  text: string;
  posted_at: Date;
  media_url: string | null;
  media_kind: 'image' | 'video' | null;
  video_s: number | null;
  analysis_state: AnalysisState | null;
  analysis_step: number | null;
  analysis_at: Date | null;
  analysis_error: string | null;
  candidate_id: number | null;
  thread_id: number | null;
  hero: string | null;
  heroes_left: number | null;
  heroes_written: number | null;
};

const count = (v: string | null) => (v === null ? null : Number(v));

/** The first two days and the last one whole, of the rest the last reading of each day: a post of the month has a thousand. */
export async function loadReadings(postIds: string[]): Promise<Map<string, Reading[]>> {
  const byPost = new Map<string, Reading[]>();
  if (postIds.length === 0) return byPost;
  const { rows } = await pool.query<{ post_id: string; measured_at: Date } & Record<Measure, string | null>>(
    `select distinct on (m.post_id, kept.at) m.post_id, m.measured_at, ${MEASURES.map((x) => `m.${x}`).join(', ')}
       from post_metrics m join x_posts p on p.id = m.post_id
       cross join lateral (select case when m.measured_at < p.posted_at + interval '50 hours' or m.measured_at > now() - interval '28 hours' then m.measured_at else date_trunc('day', m.measured_at) end as at) kept
      where m.post_id = any($1::text[])
      order by m.post_id, kept.at, m.measured_at desc`,
    [postIds],
  );
  for (const r of rows) {
    const list = byPost.get(r.post_id) ?? [];
    list.push({ at: r.measured_at.toISOString(), views: count(r.views), likes: count(r.likes), reposts: count(r.reposts), replies: count(r.replies), quotes: count(r.quotes), bookmarks: count(r.bookmarks) });
    byPost.set(r.post_id, list);
  }
  for (const list of byPost.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return byPost;
}

async function loadPosts(accountIds: number[]): Promise<Map<number, AccountPost[]>> {
  const { rows } = await pool.query<PostRow>(
    `select p.id, p.own_account_id, p.url, p.text, p.posted_at, p.media_url, p.media_kind, p.video_s,
            a.state as analysis_state, a.step as analysis_step, coalesce(a.finished_at, a.created_at) as analysis_at, a.error as analysis_error,
            f.id as candidate_id, f.thread_id, f.name as hero, f.heroes_left, f.heroes_written
       from x_posts p
       left join lateral (
         select c.id, c.thread_id, c.name, o.heroes_left, o.heroes_written
           from candidates c
           cross join lateral (
             select count(*)::int as heroes_left, count(k.post_text)::int as heroes_written from candidates k
              where k.thread_id = c.thread_id and k.status = 'accepted' and k.posted_at is null and k.hidden_at is null) o
          where c.posted_post_id = p.id limit 1) f on true
       left join lateral (select state, step, finished_at, created_at, error from post_analyses where post_id = p.id order by id desc limit 1) a on true
      where p.own_account_id = any($1::int[]) and p.posted_at > now() - make_interval(days => ${SHOWN_DAYS})
      order by p.posted_at desc`,
    [accountIds],
  );
  const readings = await loadReadings(rows.map((r) => r.id));
  const now = new Date();
  const byAccount = new Map<number, AccountPost[]>();
  for (const r of rows) {
    const known = readings.get(r.id) ?? [];
    const postedAt = r.posted_at.toISOString();
    const list = byAccount.get(r.own_account_id) ?? [];
    list.push({
      postId: r.id,
      url: r.url,
      text: r.text,
      postedAt,
      media: r.media_url && r.media_kind ? { url: r.media_url, kind: r.media_kind } : null,
      videoS: r.video_s,
      measuredAt: known.at(-1)?.at ?? null,
      measures: growthOfAll(known, postedAt),
      tempoPerHour: tempoOf(known),
      spark: known.flatMap((k) => (k.views === null ? [] : [k.views])).slice(-40),
      times: null,
      verdict: 'unknown',
      analysis: r.analysis_state && r.analysis_at ? { state: r.analysis_state, step: r.analysis_step ?? 0, at: r.analysis_at.toISOString(), error: r.analysis_error } : null,
      rising: null,
      from: r.candidate_id === null ? null : { candidateId: r.candidate_id, threadId: r.thread_id!, hero: r.hero!, left: r.heroes_left ?? 0, written: r.heroes_written ?? 0 },
    });
    byAccount.set(r.own_account_id, list);
  }
  for (const list of byAccount.values()) {
    const views = list.map((p) => ({ postId: p.postId, postedAt: p.postedAt, views: p.measures.views.now }));
    const course = list.map((p) => ({ postId: p.postId, postedAt: p.postedAt, readings: readings.get(p.postId) ?? [] }));
    for (const [i, p] of list.entries()) {
      const usual = usualViews(views, p.postId, now);
      const ageHours = (now.getTime() - Date.parse(p.postedAt)) / HOUR_MS;
      Object.assign(p, verdictOf(p.measures.views.now, usual, ageHours));
      if (ageHours < 48) p.rising = risingOf(course[i]!, course.filter((_, at) => at !== i), usual, now);
    }
  }
  return byAccount;
}

async function assemble(rows: AccountRow[]): Promise<{ accounts: OwnAccount[]; posts: Map<number, AccountPost[]> }> {
  const ids = rows.map((r) => r.id);
  const posts = await loadPosts(ids);
  // One reading a day is enough for the line and for the growth over weeks; the last day is kept whole.
  const { rows: followers } = await pool.query<{ account_id: number; measured_at: Date; followers: string }>(
    `select account_id, measured_at, followers from own_account_metrics
      where account_id = any($1::int[]) and measured_at > now() - interval '40 days' order by measured_at`,
    [ids],
  );
  const niches = await accountNiches(rows[0]!.niche_id);
  const now = new Date();
  const dayFrom = dayStartIn(now, config.reportTimeZone);
  const yesterdayFrom = yesterdayStartIn(dayFrom, config.reportTimeZone);
  const { rows: reposts } = await pool.query<{ account_id: number; reposted_at: Date; original_handle: string | null }>(
    'select account_id, reposted_at, original_handle from own_reposts where account_id = any($1::int[]) and reposted_at >= $2',
    [ids, dayFrom],
  );
  const accounts = rows.map((r): OwnAccount => {
    const mine = posts.get(r.id) ?? [];
    const younger = (days: number) => mine.filter((p) => now.getTime() - Date.parse(p.postedAt) < days * 24 * HOUR_MS);
    const month = younger(30);
    const readings = followers.filter((f) => f.account_id === r.id).map((f) => ({ at: f.measured_at.toISOString(), n: Number(f.followers) }));
    const daily = new Map(readings.map((f) => [f.at.slice(0, 10), f.n]));
    const best = month.reduce<AccountPost | null>((top, p) => ((p.measures.views.now ?? -1) > (top?.measures.views.now ?? -1) ? p : top), null);
    const lastPostAt = mine[0]?.postedAt ?? null;
    return {
      id: r.id,
      handle: r.handle,
      name: r.name,
      avatarUrl: r.avatar_url,
      niche: nicheMark(niches.get(r.handle.toLowerCase())),
      state: ownState(r.state, lastPostAt, now),
      trouble: r.trouble,
      addedAt: r.added_at.toISOString(),
      readAt: r.read_at?.toISOString() ?? null,
      lastPostAt,
      followers: { now: readings.at(-1)?.n ?? null, day: followerGain(readings, 1), week: followerGain(readings, 7), month: followerGain(readings, 30), spark: [...daily.values()] },
      posts: { week: younger(7).length, month: month.length },
      usualViews: usualViews(mine.map((p) => ({ postId: p.postId, postedAt: p.postedAt, views: p.measures.views.now })), null, now),
      totals: Object.fromEntries(MEASURES.map((m) => [m, addUp(month.map((p) => p.measures[m]))])) as OwnAccount['totals'],
      best: best && best.measures.views.now !== null ? { postId: best.postId, views: best.measures.views.now } : null,
      today: dayOf(mine, dayFrom, reposts.filter((x) => x.account_id === r.id).map((x) => ({ at: x.reposted_at.toISOString(), of: x.original_handle }))),
      yesterday: r.added_at >= dayFrom ? null : postsBetween(mine, yesterdayFrom, dayFrom),
    };
  });
  return { accounts, posts };
}

const ACCOUNT_SQL = 'select id, niche_id, handle, name, avatar_url, state, trouble, added_at, read_at from own_accounts where removed_at is null';

export async function listOwnAccounts(nicheId: number): Promise<OwnAccount[]> {
  const { rows } = await pool.query<AccountRow>(`${ACCOUNT_SQL} and niche_id = $1 order by added_at, id`, [nicheId]);
  return rows.length > 0 ? (await assemble(rows)).accounts : [];
}

export async function loadOwnAccount(id: number): Promise<OwnAccountResponse | null> {
  const { rows } = await pool.query<AccountRow>(`${ACCOUNT_SQL} and id = $1`, [id]);
  if (rows.length === 0) return null;
  const [{ accounts, posts }, forPicture, growth] = await Promise.all([assemble(rows), loadPicturePosts([id]), loadGrowth(id, rows[0]!.added_at)]);
  return { account: accounts[0]!, posts: posts.get(id) ?? [], picture: buildPicture(judge(forPicture.get(id) ?? [], new Date()), config.reportTimeZone), growth };
}

/** Readings this long before a window say where an older post stood when it began. */
const BASE_HOURS = 72;

/** What the account's posts gained by the hour over the last day and by the day since it was added. */
export async function loadGrowth(accountId: number, addedAt: Date): Promise<AccountGrowth> {
  const now = new Date();
  const tz = config.reportTimeZone;
  const hours = hourStarts(now);
  const days = dayStarts(addedAt, now, tz);
  const hourFrom = new Date(hours[0]! - BASE_HOURS * HOUR_MS);
  const dayFrom = new Date(days[0]! - BASE_HOURS * HOUR_MS);
  type Row = { post_id: string; at: Date | string; views: string | null; likes: string | null };
  // The last reading of each hour or day is all the bars need: the highest is the last, counts only rise.
  const [{ rows: posted }, { rows: byHour }, { rows: byDay }] = await Promise.all([
    pool.query<{ id: string; posted_at: Date }>('select id, posted_at from x_posts where own_account_id = $1', [accountId]),
    pool.query<Row>(
      `select m.post_id, date_trunc('hour', m.measured_at) as at, max(m.views) as views, max(m.likes) as likes
         from post_metrics m join x_posts p on p.id = m.post_id
        where p.own_account_id = $1 and m.measured_at >= $2 group by 1, 2`,
      [accountId, hourFrom],
    ),
    pool.query<Row>(
      `select m.post_id, to_char(m.measured_at at time zone $3, 'YYYY-MM-DD') as at, max(m.views) as views, max(m.likes) as likes
         from post_metrics m join x_posts p on p.id = m.post_id
        where p.own_account_id = $1 and m.measured_at >= $2 group by 1, 2`,
      [accountId, dayFrom, tz],
    ),
  ]);
  const born = new Map(posted.map((p) => [p.id, p.posted_at.getTime()]));
  const point = (r: Row, at: number): GrowthPoint => ({ postId: r.post_id, at, views: count(r.views), likes: count(r.likes) });
  // A day's readings stand at its start; the days before the first one only set where the posts stood.
  const dayAt = new Map(days.map((d) => [localDate(d, tz), d]));
  const dayPoints = byDay.map((r) => point(r, dayAt.get(String(r.at)) ?? (String(r.at) < localDate(days[0]!, tz) ? days[0]! - 1 : days.at(-1)!)));
  return {
    added: addedAt.toISOString(),
    hourly: growthBars(byHour.map((r) => point(r, new Date(r.at).getTime())), born, hours),
    daily: growthBars(dayPoints, born, days),
    timeZone: tz,
  };
}

/** Posts with what they are like: their topic by the labels, and the style when the text came from the panel. */
export async function loadPicturePosts(accountIds: number[]): Promise<Map<number, PicturePost[]>> {
  const { rows } = await pool.query<{ id: string; own_account_id: number; text: string; posted_at: Date; media_kind: 'image' | 'video' | null; video_s: number | null; views: string | null; topic: string | null; from_panel: boolean; style: string | null }>(
    `select p.id, p.own_account_id, p.text, p.posted_at, p.media_kind, p.video_s, g.name as topic, (c.id is not null) as from_panel, c.style,
            (select max(m.views) from post_metrics m where m.post_id = p.id) as views
       from x_posts p
       left join categories g on g.id = p.category_id
       left join lateral (
         select k.id, (select j.style from post_jobs j where j.candidate_id = k.id and j.kind = 'write' and j.state = 'done' and j.finished_at <= p.posted_at order by j.id desc limit 1) as style
           from candidates k where k.posted_post_id = p.id limit 1) c on true
      where p.own_account_id = any($1::int[]) and p.posted_at > now() - make_interval(days => ${SHOWN_DAYS})`,
    [accountIds],
  );
  const byAccount = new Map<number, PicturePost[]>();
  for (const r of rows) {
    const list = byAccount.get(r.own_account_id) ?? [];
    const style = r.from_panel ? (POST_STYLES.find((s) => s.id === r.style)?.name ?? 'из панели') : null;
    list.push({ postId: r.id, text: r.text, postedAt: r.posted_at.toISOString(), views: count(r.views), media: r.media_kind, videoS: r.video_s, topic: r.topic, style });
    byAccount.set(r.own_account_id, list);
  }
  return byAccount;
}

/** Posts that are taking off now, the fastest first. Asked for by every open panel every minute or two, counted once a minute. */
let counted: { nicheId: number; at: number; posts: RisingPost[] } | null = null;
export async function listRising(nicheId: number): Promise<RisingPost[]> {
  if (counted?.nicheId === nicheId && Date.now() - counted.at < 60_000) return counted.posts;
  const { rows } = await pool.query<{ id: number; handle: string }>('select id, handle from own_accounts where niche_id = $1 and removed_at is null', [nicheId]);
  const fresh = rows.length > 0 ? await pool.query(`select 1 from x_posts where own_account_id = any($1::int[]) and posted_at > now() - interval '48 hours' limit 1`, [rows.map((r) => r.id)]) : null;
  const byAccount = fresh?.rowCount ? await loadPosts(rows.map((r) => r.id)) : new Map<number, AccountPost[]>();
  const posts = rows
    .flatMap((a) => (byAccount.get(a.id) ?? []).filter((p) => p.rising).map((post) => ({ accountId: a.id, handle: a.handle, post })))
    .sort((a, b) => b.post.rising!.times - a.post.rising!.times);
  counted = { nicheId, at: Date.now(), posts };
  return posts;
}

/** Null on success, otherwise what to tell the operator. An account taken off before comes back with its history. */
export async function addOwnAccount(nicheId: number, input: string): Promise<string | null> {
  const handle = parseHandle(input);
  if (!handle) return 'Нужно имя аккаунта (@имя) или ссылка на его страницу в X.';
  const { rowCount } = await pool.query(
    `insert into own_accounts (niche_id, handle) values ($1, $2)
     on conflict (niche_id, lower(handle)) do update set removed_at = null, added_at = now(), state = 'new', misses = 0, trouble = null, tried_at = null, deep_at = null
       where own_accounts.removed_at is not null`,
    [nicheId, handle],
  );
  return rowCount ? null : `Аккаунт @${handle} уже в списке.`;
}

/** Takes the account off the list. Its history stays; posts the collector had brought go back to the feed. */
export async function removeOwnAccount(id: number): Promise<string | null> {
  const { rowCount } = await pool.query('update own_accounts set removed_at = now() where id = $1 and removed_at is null', [id]);
  if (!rowCount) return 'Аккаунт не найден.';
  await pool.query(
    `update x_posts p set origin = p.origin_before, origin_before = null
      where p.own_account_id = $1 and p.origin = 'own' and p.origin_before is not null
        and not exists (select 1 from candidates c where c.posted_post_id = p.id)`,
    [id],
  );
  return null;
}
