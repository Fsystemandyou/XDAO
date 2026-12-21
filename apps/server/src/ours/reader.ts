/**
 * Keeps the numbers of the team's own accounts: followers, and the counters of every post of the last month.
 * One account takes two questions every half an hour, and once a day a few more for the older posts.
 */
import { config } from '../config';
import { pool } from '../db';
import { ingestPosts } from '../collect/ingest';
import { leaveService, serviceRests } from '../collect/bylink';
import { linkPublished } from './link';
import { aroundNote, askPosts, askProfile, askSecond, askStatusOf, type Profile, type ProfilePost, type Repost, type SecondReading } from './profile';

const EVERY_MINUTES = 30;
/** While a post is young its first hours are being counted: they tell whether it is taking off. */
const YOUNG_MINUTES = 15;
const YOUNG_HOURS = 8;
/** After a reading that did not work. */
const AGAIN_MINUTES = 10;
/** One that has just been added: somebody is waiting to see it. */
const NEW_AGAIN_MINUTES = 2;
/** An account X does not show is asked for rarely, but asked: it may come back. */
const MISSING_MINUTES = 60;
const PAUSE_MS = 2000;
/** Twenty posts a page. The month of an account that posts ten times a day is fifteen pages. */
const DEEP_PAGES = 15;
const MONTH_MS = 30 * 24 * 3_600_000;

type Due = { id: number; niche_id: number; handle: string; misses: number; deep: boolean };

/** Accounts that are certainly there. The service sometimes says "not found" about everybody (seen on 19.12.2026). */
const SURELY_THERE = ['BBCWorld', 'Reuters', 'AP', 'CNN', 'NASA', 'Variety', 'NBA', 'netflix', 'nytimes', 'ESPN'];
/** A quicker answer comes out of the service's memory and proves nothing about now. */
const REMEMBERED_MS = 150;

/** Whether the service can find anybody at the moment. */
async function findsAnybody(): Promise<boolean> {
  const order = [...SURELY_THERE].sort(() => Math.random() - 0.5);
  for (const handle of order.slice(0, 4)) {
    await pause();
    const started = Date.now();
    const got = await askProfile(handle);
    if (got.kind === 'profile' && Date.now() - started < REMEMBERED_MS) continue;
    return got.kind === 'profile';
  }
  return false;
}

/** How many known posts are read one by one when the list of posts is not given. */
const KNOWN_READ = 8;

/** Posts asked for by their links, with what the answers say about their author. */
async function readEach(ids: string[]): Promise<{ posts: ProfilePost[]; author: Profile | null }> {
  const posts: ProfilePost[] = [];
  let author: Profile | null = null;
  for (const id of ids) {
    if (serviceRests()) break;
    const got = await askStatusOf(id);
    if (got) {
      posts.push(got.post);
      author = got.author ?? author;
    }
    await new Promise((r) => setTimeout(r, PAUSE_MS / 2));
  }
  return { posts, author };
}

type Around = { profile: Profile; closed: boolean; posts: ProfilePost[]; whole: boolean; lagMinutes: number | null };

/** The account when its profile or its list of posts is not given: by the second service and by the posts already known. */
async function readAround(account: Due, second: SecondReading | null): Promise<Around | null> {
  if (second?.closed) return { profile: second.profile, closed: true, posts: [], whole: true, lagMinutes: null };
  const { rows } = await pool.query<{ id: string }>(
    `select id from x_posts where own_account_id = $1 and posted_at > now() - interval '30 days' order by posted_at desc limit ${KNOWN_READ}`,
    [account.id],
  );
  const ids = [...new Set([...(second?.postIds ?? []), ...rows.map((r) => r.id)])];
  const { posts, author } = await readEach(ids);
  const own = posts.filter((p) => p.authorHandle.toLowerCase() === account.handle.toLowerCase());
  const profile = author?.handle.toLowerCase() === account.handle.toLowerCase() ? author : second?.profile;
  const lagMinutes = second?.fetchedAt ? Math.max(0, Math.round((Date.now() - Date.parse(second.fetchedAt)) / 60_000)) : null;
  return profile ? { profile, closed: false, posts: own, whole: second !== null && (own.length > 0 || ids.length === 0), lagMinutes } : null;
}

/** Reposts are kept apart from posts: they are not the account's own, but they show it was not silent. */
async function keepReposts(accountId: number, reposts: Repost[]): Promise<void> {
  for (const r of reposts) {
    await pool.query(
      `insert into own_reposts (id, account_id, original_id, original_handle, reposted_at) values ($1, $2, $3, $4, $5) on conflict (id) do nothing`,
      [r.id, accountId, r.originalId, r.originalHandle, r.at],
    );
  }
}


const pause = () => new Promise((r) => setTimeout(r, PAUSE_MS));

/** Stores the posts as the team's own. One the collector brought before is from now on not somebody else's hit. */
export async function keepOwnPosts(account: { id: number; niche_id: number }, posts: ProfilePost[]): Promise<void> {
  for (const p of posts) {
    await pool.query(
      `insert into x_posts (id, niche_id, origin, author_handle, url, text, posted_at, own_account_id, video_s, link_read_at)
       values ($1, $2, 'own', $3, $4, $5, $6, $7, $8, now())
       on conflict (id) do update
             set origin_before = case when x_posts.origin = 'own' then x_posts.origin_before else x_posts.origin end, origin = 'own',
                 own_account_id = excluded.own_account_id, video_s = coalesce(excluded.video_s, x_posts.video_s), link_read_at = now(), link_misses = 0,
                 text = case when excluded.text <> '' then excluded.text else x_posts.text end, text_cut = false`,
      [p.id, account.niche_id, p.authorHandle, p.url, p.text, p.postedAt, account.id, p.videoS],
    );
  }
  await ingestPosts(account.niche_id, null, posts);
}

async function readAccount(account: Due): Promise<{ posts: number; trouble: string | null }> {
  const fail = async (reason: string, refused: boolean) => {
    // Only a refusal concerns everybody who reads through the service.
    if (refused) leaveService(true);
    await pool.query('update own_accounts set tried_at = now(), trouble = $2 where id = $1', [account.id, reason]);
    return { posts: 0, trouble: reason };
  };
  const got = await askProfile(account.handle);
  if (got.kind === 'trouble' && got.refused) return fail(got.reason, true);
  // Asked once a reading: for its reposts, and for the posts when the first service does not give them.
  let second: SecondReading | null | undefined;
  const askSecondOnce = async () => (second === undefined ? (second = await askSecond(account.handle)) : second);
  const around = got.kind === 'missing' || got.kind === 'trouble' ? await readAround(account, await askSecondOnce()) : null;
  if (!around && got.kind === 'trouble') return fail(got.reason, false);
  if (!around && got.kind === 'missing') {
    if (!(await findsAnybody())) return fail('сервис чтения сейчас не находит никого', false);
    // Once may be the service's slip.
    await pool.query(
      `update own_accounts set misses = misses + 1, state = case when misses >= 1 or state = 'new' then 'missing' else state end, tried_at = now(), trouble = null, read_at = case when misses >= 1 or state = 'new' then now() else read_at end where id = $1`,
      [account.id],
    );
    return { posts: 0, trouble: null };
  }
  const profile = around?.profile ?? (got as { profile: Profile }).profile;
  if (profile.followers !== null) await pool.query('insert into own_account_metrics (account_id, followers, posts) values ($1, $2, $3)', [account.id, profile.followers, profile.posts]);
  const closed = around?.closed ?? got.kind === 'closed';
  // Known to be there, whatever becomes of its posts.
  await pool.query(`update own_accounts set handle = $2, name = $3, avatar_url = coalesce($4, avatar_url), state = $5, misses = 0 where id = $1`, [account.id, profile.handle, profile.name, profile.avatarUrl, closed ? 'closed' : 'active']);

  const done = async (posts: number, deep: boolean, note: string | null) => {
    await keepReposts(account.id, (await askSecondOnce())?.reposts ?? []);
    await pool.query('update own_accounts set trouble = $3, read_at = now(), tried_at = now(), deep_at = case when $2 then now() else deep_at end where id = $1', [account.id, deep, note]);
    return { posts, trouble: null };
  };
  /** Not from the list of posts: a new one may be missing, and the whole month stays asked for. */
  const settle = async (found: Around) => {
    await keepOwnPosts(account, found.posts);
    if (found.posts.length === 0 && !found.whole) return fail('список постов сейчас не отдаётся', false);
    // Never silent: the second service's list is an hour old, and a post it does not name is not found.
    return done(found.posts.length, false, aroundNote(found));
  };
  if (closed) return done(0, false, null);
  if (around) return settle(around);

  let cursor: string | null = null;
  let kept = 0;
  for (let page = 0; profile.posts !== 0 && page < (account.deep ? DEEP_PAGES : 1); page++) {
    await pause();
    const answer = await askPosts(account.handle, cursor);
    if (answer.kind === 'trouble') {
      if (answer.refused || page > 0) return { ...(await fail(answer.reason, answer.refused)), posts: kept };
      return settle((await readAround(account, await askSecondOnce())) ?? { profile, closed: false, posts: [], whole: false, lagMinutes: null });
    }
    const fresh = answer.posts.filter((p) => Date.now() - Date.parse(p.postedAt) < 3 * MONTH_MS);
    await keepOwnPosts(account, fresh);
    kept += fresh.length;
    cursor = answer.next;
    if (!cursor || !answer.oldest || Date.now() - Date.parse(answer.oldest) > MONTH_MS) break;
  }
  return done(kept, account.deep, null);
}

/** Reads the accounts whose time has come. Returns lines for the dispatcher's window. */
export async function readOwnAccounts(stopping: () => boolean): Promise<string[]> {
  if (!config.postReadUrl || serviceRests()) return [];
  const { rows } = await pool.query<Due>(
    `select id, niche_id, handle, misses, (deep_at is null or deep_at < now() - interval '1 day') as deep
       from own_accounts
      where removed_at is null
        and (tried_at is null
             or tried_at < now() - make_interval(mins => case when trouble is not null and read_at is distinct from tried_at then case when state = 'new' then $4::int else $1::int end
                                                            when state = 'missing' then $3::int
                                                            when exists (select 1 from x_posts p where p.own_account_id = own_accounts.id and p.posted_at > now() - make_interval(hours => $6::int)) then $5::int
                                                            else $2::int end))
      order by read_at nulls first, id`,
    [AGAIN_MINUTES, EVERY_MINUTES, MISSING_MINUTES, NEW_AGAIN_MINUTES, YOUNG_MINUTES, YOUNG_HOURS],
  );
  const lines: string[] = [];
  for (const account of rows) {
    if (stopping() || serviceRests()) break;
    const read = await readAccount(account);
    if (read.trouble) lines.push(`аккаунт ${account.id}: не прочитан (${read.trouble}), попробую позже`);
    else if (account.deep && read.posts > 0) lines.push(`аккаунт ${account.id}: прочитан, постов ${read.posts}`);
    if (read.posts > 0) {
      const linked = await linkPublished(account.niche_id);
      if (linked > 0) lines.push(`аккаунт ${account.id}: узнал постов, написанных в панели: ${linked}`);
    }
    await pause();
  }
  return lines;
}
