/**
 * Reads a public post again by its link: the full text, the picture and the current view count.
 *
 * The collector's files give a post as the feed showed it, and only while it stays in the feed. What
 * has become a залёт, or is close to it, is asked for here one post at a time through a public
 * reading service (FxTwitter). So are a post a thread was asked for by its link, and the posts the
 * team has published itself. No account and no sign-in is involved, only the post's number is
 * sent. When the service says no, it is left alone for a while.
 */
import { parseMedia, type RawPost } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { ingestPosts } from './ingest';

const TIMEOUT_MS = 20_000;
/** Between two posts. */
const PAUSE_MS = 3000;
const BATCH = 20;
/** After a refusal of the service; a lost connection or a slow answer is worth only a short rest. */
const REST_MS = 30 * 60_000;
const SHORT_REST_MS = 5 * 60_000;
/** The share of the threshold from which a post is worth watching. */
const NEAR = 0.3;

export interface KnownPost {
  id: string;
  url: string;
  authorHandle: string;
  postedAt: string;
  /** The last known view count. */
  views: number | null;
  hasMedia: boolean;
}

/** 'odd' is trouble with this one post, 'trouble' is trouble with the service. */
export type LinkReading = { kind: 'post'; post: RawPost } | { kind: 'gone' } | { kind: 'odd'; reason: string } | { kind: 'trouble'; reason: string; refused?: boolean };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** What the service answered about a post, as the intake takes it. */
export function readAnswer(raw: unknown, known: KnownPost, at: Date): LinkReading {
  const answer = obj(raw);
  if (!answer) return { kind: 'trouble', reason: 'непонятный ответ' };
  // 401 is a post of a closed account, 404 a deleted one.
  if (answer.code === 401 || answer.code === 404) return { kind: 'gone' };
  const tweet = obj(answer.tweet);
  if (answer.code === 403 || answer.code === 429 || (typeof answer.code === 'number' && answer.code >= 500)) return { kind: 'trouble', reason: `ответ ${answer.code}`, refused: true };
  if (answer.code !== 200 || !tweet) return { kind: 'odd', reason: `ответ ${String(answer.code)}` };
  if (tweet.id !== known.id) return { kind: 'odd', reason: 'ответ про другой пост' };

  const all = obj(tweet.media)?.all;
  const first = Array.isArray(all) ? obj(all[0]) : null;
  const moving = first?.type === 'video' || first?.type === 'gif';
  const picture = first ? (moving ? first.thumbnail_url : first.url) : null;

  // The service may answer from its memory: an older, smaller count would turn the pace negative.
  const views = num(tweet.views);
  return {
    kind: 'post',
    post: {
      id: known.id,
      authorHandle: known.authorHandle,
      url: known.url,
      text: typeof tweet.text === 'string' ? tweet.text.trim() : '',
      postedAt: known.postedAt,
      views: views !== null && views > 0 && (known.views === null || views >= known.views) ? views : null,
      likes: num(tweet.likes),
      reposts: num(tweet.retweets),
      replies: num(tweet.replies),
      measuredAt: at.toISOString(),
      media: known.hasMedia ? null : parseMedia(typeof picture === 'string' ? picture : null, moving),
    },
  };
}

async function ask(known: KnownPost): Promise<LinkReading> {
  let res: Response;
  try {
    res = await fetch(`${config.postReadUrl}/status/${encodeURIComponent(known.id)}`, {
      headers: { 'user-agent': 'post-reader/1.0', accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { kind: 'trouble', reason: err instanceof Error ? err.message : String(err) };
  }
  if (res.status === 403 || res.status === 429 || res.status >= 500) {
    await res.body?.cancel().catch(() => undefined);
    return { kind: 'trouble', reason: `ответ ${res.status}`, refused: true };
  }
  return readAnswer(await res.json().catch(() => null), known, new Date());
}

type DuePost = KnownPost & { nicheId: number; textCut: boolean };
type DueRow = { id: string; url: string; author_handle: string; posted_at: Date; views: string | null; has_media: boolean; text_cut: boolean; niche_id: number };

const toDue = (r: DueRow): DuePost => ({
  id: r.id,
  url: r.url,
  authorHandle: r.author_handle,
  postedAt: r.posted_at.toISOString(),
  views: r.views === null ? null : Number(r.views),
  hasMedia: r.has_media,
  textCut: r.text_cut,
  nicheId: r.niche_id,
});

/** The team's own posts: every two hours while they are fresh, then once a day for a month. */
async function ownPosts(): Promise<DuePost[]> {
  const { rows } = await pool.query<DueRow>(
    `select p.id, p.url, p.author_handle, p.posted_at, p.niche_id, p.text_cut, (p.media_url is not null) as has_media,
            (select m.views from post_metrics m where m.post_id = p.id order by m.measured_at desc limit 1) as views
       from x_posts p
      where p.origin = 'own' and p.link_misses < 3 and p.posted_at > now() - interval '30 days'
        and (p.link_read_at is null
             or p.link_read_at < now() - case when p.posted_at > now() - interval '3 days' then interval '2 hours' else interval '1 day' end)
      order by p.link_read_at nulls first
      limit $1`,
    [BATCH],
  );
  return rows.map(toDue);
}

/**
 * Залёты are read again every two hours, posts close to the threshold every hour. A cut text or a
 * missing picture is asked for at once, but only once: a post may simply have no picture.
 */
async function duePosts(): Promise<DuePost[]> {
  const { rows } = await pool.query<DueRow>(
    `select p.id, p.url, p.author_handle, p.posted_at, p.niche_id, p.text_cut, l.views, (p.media_url is not null) as has_media
       from x_posts p
       join niches n on n.id = p.niche_id
       cross join lateral (
         select m.views, m.measured_at from post_metrics m where m.post_id = p.id order by m.measured_at desc limit 1) l
       cross join lateral (
         select now() - case when l.views >= n.min_views then interval '2 hours' else interval '1 hour' end as before) due
      where p.origin = 'feed' and p.text <> ''
        and p.posted_at >= now() - make_interval(hours => n.window_hours)
        and l.views >= n.min_views * $1::float8
        and p.link_misses < 3
        and ((p.link_read_at is null and (p.text_cut or p.media_url is null))
             or (l.measured_at < due.before and (p.link_read_at is null or p.link_read_at < due.before)))
      order by l.views >= n.min_views desc, p.link_read_at nulls first, l.views desc
      limit $2`,
    [NEAR, BATCH],
  );
  return rows.map(toDue);
}

export interface LinkPass {
  read: number;
  measured: number;
  texts: number;
  pictures: number;
  gone: number;
  /** Why the service is being left alone, if it has just refused. */
  trouble: string | null;
}

let restingUntil = 0;

/** Asks for one post and stores what came. */
async function readOne(known: DuePost): Promise<LinkReading> {
  const reading = await ask(known);
  if (reading.kind === 'trouble') {
    restingUntil = Date.now() + (reading.refused ? REST_MS : SHORT_REST_MS);
    return reading;
  }
  if (reading.kind === 'post') await ingestPosts(known.nicheId, null, [reading.post]);
  await pool.query('update x_posts set link_read_at = now(), link_misses = case when $2 then link_misses + 1 else 0 end where id = $1', [known.id, reading.kind !== 'post']);
  return reading;
}

/**
 * Posts that a queued thread waits for: a pasted link of a post nobody has brought yet, or a post of
 * which only the beginning is known. Asked for at once, each one once. Returns how many were read.
 */
export async function readForThreads(): Promise<number> {
  if (!config.postReadUrl || Date.now() < restingUntil) return 0;
  const { rows } = await pool.query<DueRow>(
    `select p.id, p.url, p.author_handle, p.posted_at, p.niche_id, p.text_cut, (p.media_url is not null) as has_media,
            (select m.views from post_metrics m where m.post_id = p.id order by m.measured_at desc limit 1) as views
       from x_posts p
      where (p.text = '' or p.text_cut) and p.link_read_at is null
        and exists (select 1 from threads t where t.source_post_id = p.id and t.status = 'queued')
      order by p.first_seen_at
      limit 5`,
  );
  let read = 0;
  for (const known of rows.map(toDue)) {
    const reading = await readOne(known);
    if (reading.kind === 'trouble') {
      console.error(`${new Date().toISOString()} [нити] пост по ссылке не прочитан: ${reading.reason}`);
      break;
    }
    if (reading.kind === 'post') read++;
    // With only the beginning at hand the thread still has something to go by.
    if (known.textCut) continue;
    const why = reading.kind === 'gone' ? 'Пост по этой ссылке не открывается: он удалён или аккаунт закрыт.' : reading.kind === 'odd' ? `Пост по этой ссылке не прочитался (${reading.reason}).` : reading.post.text === '' ? 'В посте нет текста, сюжет разобрать не из чего.' : null;
    if (why) await pool.query(`update threads set status = 'failed', error = $2, finished_at = now() where source_post_id = $1 and status = 'queued'`, [known.id, why]);
  }
  return read;
}

export async function readByLinks(stopping: () => boolean): Promise<LinkPass> {
  const result: LinkPass = { read: 0, measured: 0, texts: 0, pictures: 0, gone: 0, trouble: null };
  if (!config.postReadUrl || Date.now() < restingUntil) return result;

  for (const known of [...(await ownPosts()), ...(await duePosts())]) {
    if (stopping()) break;
    const before = known.views;
    const reading = await readOne(known);
    if (reading.kind === 'trouble') {
      result.trouble = reading.reason;
      break;
    }
    if (reading.kind !== 'post') {
      result.gone++;
    } else {
      const { post } = reading;
      result.read++;
      if (post.views !== null && post.views !== before) result.measured++;
      if (known.textCut && post.text !== '') result.texts++;
      if (post.media) result.pictures++;
    }
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  return result;
}
