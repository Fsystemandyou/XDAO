/**
 * Reads a public post again by its link: the full text, the picture and the current view count.
 *
 * The collector's files give a post as the feed showed it, and only while it stays in the feed. What
 * has become a залёт, or is close to it, is asked for here one post at a time through a public
 * reading service (FxTwitter). No account and no sign-in is involved, only the post's number is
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
/** After a refusal or a failure of the service. */
const REST_MS = 30 * 60_000;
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

export type LinkReading = { kind: 'post'; post: RawPost } | { kind: 'gone' } | { kind: 'trouble'; reason: string };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** What the service answered about a post, as the intake takes it. */
export function readAnswer(raw: unknown, known: KnownPost, at: Date): LinkReading {
  const answer = obj(raw);
  if (!answer) return { kind: 'trouble', reason: 'непонятный ответ' };
  // 401 is a post of a closed account, 404 a deleted one.
  if (answer.code === 401 || answer.code === 404) return { kind: 'gone' };
  const tweet = obj(answer.tweet);
  if (answer.code !== 200 || !tweet) return { kind: 'trouble', reason: `ответ ${String(answer.code)}` };
  if (tweet.id !== known.id) return { kind: 'trouble', reason: 'ответ про другой пост' };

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
  if (res.status === 429 || res.status >= 500) {
    await res.body?.cancel().catch(() => undefined);
    return { kind: 'trouble', reason: `ответ ${res.status}` };
  }
  return readAnswer(await res.json().catch(() => null), known, new Date());
}

/**
 * Залёты are read again every two hours, posts close to the threshold every hour. A cut text or a
 * missing picture is asked for at once, but only once: a post may simply have no picture.
 */
async function duePosts(): Promise<(KnownPost & { nicheId: number; textCut: boolean })[]> {
  const { rows } = await pool.query<{ id: string; url: string; author_handle: string; posted_at: Date; views: string; has_media: boolean; text_cut: boolean; niche_id: number }>(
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
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    authorHandle: r.author_handle,
    postedAt: r.posted_at.toISOString(),
    views: Number(r.views),
    hasMedia: r.has_media,
    textCut: r.text_cut,
    nicheId: r.niche_id,
  }));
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

export async function readByLinks(stopping: () => boolean): Promise<LinkPass> {
  const result: LinkPass = { read: 0, measured: 0, texts: 0, pictures: 0, gone: 0, trouble: null };
  if (!config.postReadUrl || Date.now() < restingUntil) return result;

  for (const known of await duePosts()) {
    if (stopping()) break;
    const reading = await ask(known);
    if (reading.kind === 'trouble') {
      restingUntil = Date.now() + REST_MS;
      result.trouble = reading.reason;
      break;
    }
    if (reading.kind === 'gone') {
      result.gone++;
    } else {
      const { post } = reading;
      const stored = await ingestPosts(known.nicheId, null, [post]);
      result.read++;
      result.measured += stored.measured;
      if (known.textCut && post.text !== '') result.texts++;
      if (post.media) result.pictures++;
    }
    await pool.query('update x_posts set link_read_at = now(), link_misses = case when $2 then link_misses + 1 else 0 end where id = $1', [known.id, reading.kind === 'gone']);
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  return result;
}
