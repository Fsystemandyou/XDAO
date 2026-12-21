/**
 * Reads a public profile and its posts through the same open service single posts are read through (FxTwitter).
 * No account and no sign-in is involved. Only what the service answers is taken apart here; storing is in reader.ts.
 */
import { parseMedia, type RawPost } from '@xdao/shared';
import { config } from '../config';

const TIMEOUT_MS = 25_000;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export interface Profile {
  handle: string;
  name: string | null;
  avatarUrl: string | null;
  followers: number | null;
  posts: number | null;
}

export interface ProfilePost extends RawPost {
  videoS: number | null;
  /** A small copy of the video, to look at; null when it has none. */
  videoUrl: string | null;
}

/** 'missing': X does not show such an account. 'closed': it is there, its posts are for its followers only. */
export type ProfileReading = { kind: 'profile'; profile: Profile } | { kind: 'missing' } | { kind: 'closed'; profile: Profile } | { kind: 'trouble'; reason: string; refused: boolean };
export type PostsReading = { kind: 'posts'; posts: ProfilePost[]; next: string | null; oldest: string | null } | { kind: 'trouble'; reason: string; refused: boolean };

/** It asks us to stop. A 500 is not that: the service often fails on one profile and gives the next. */
const refusedBy = (code: unknown): boolean => code === 403 || code === 429;

export function readProfileAnswer(raw: unknown, handle: string): ProfileReading {
  const answer = obj(raw);
  if (!answer) return { kind: 'trouble', reason: 'непонятный ответ', refused: false };
  if (answer.code === 404) return { kind: 'missing' };
  const user = obj(answer.user);
  if (answer.code !== 200 || !user) return { kind: 'trouble', reason: `ответ ${String(answer.code)}`, refused: refusedBy(answer.code) };
  if (String(user.screen_name).toLowerCase() !== handle.toLowerCase()) return { kind: 'trouble', reason: 'ответ про другой аккаунт', refused: false };
  const picture = str(user.avatar_url);
  const profile = {
    handle: String(user.screen_name),
    name: str(user.name),
    avatarUrl: picture && /^https:\/\/pbs\.twimg\.com\/profile_images\//.test(picture) ? picture.replace(/_normal(\.\w+)$/, '_200x200$1') : null,
    followers: num(user.followers),
    posts: num(user.statuses) ?? num(user.tweets),
  };
  return { kind: user.protected === true ? 'closed' : 'profile', profile };
}

/** Only X's own video server is taken. */
const onVideoServer = (v: unknown): string | null => {
  const url = str(v);
  return url && /^https:\/\/video\.twimg\.com\//.test(url) ? url : null;
};

/** The copies of a video as MP4 files, the smallest first. */
const copiesOf = (media: Record<string, unknown>) =>
  (Array.isArray(media.formats) ? media.formats : [])
    .map(obj)
    .flatMap((f) => (f && f.container === 'mp4' && onVideoServer(f.url) ? [{ url: onVideoServer(f.url)!, rate: num(f.bitrate) ?? 0 }] : []))
    .sort((a, b) => a.rate - b.rate);

/** The smallest copy that still shows faces and captions. */
export function videoCopy(media: Record<string, unknown>): string | null {
  const copies = copiesOf(media);
  return (copies.find((c) => c.rate >= 600_000) ?? copies.at(-1))?.url ?? onVideoServer(media.url);
}

/** Above this stands the 4K copy: several times the size, and the finished file is never larger than Full HD. */
const FULL_HD_RATE = 12_000_000;

/** The first video of a post in its best copy, or that of the post it quotes; null when neither has one. */
export function bestVideo(status: unknown): string | null {
  const all = obj(obj(status)?.media)?.all;
  const media = (Array.isArray(all) ? all : []).map(obj).find((m) => m?.type === 'video' || m?.type === 'gif');
  if (media) {
    const copies = copiesOf(media);
    return (copies.filter((c) => c.rate <= FULL_HD_RATE).at(-1) ?? copies[0])?.url ?? onVideoServer(media.url);
  }
  const quoted = obj(obj(status)?.quote);
  return quoted ? bestVideo({ media: quoted.media }) : null;
}

/** One post as the second version of the service gives it, also inside a profile. Null when it is not a post. */
export function readStatus(raw: unknown, at: Date): (ProfilePost & { isAnswer: boolean }) | null {
  const s = obj(raw);
  const author = obj(s?.author);
  const id = str(s?.id);
  const handle = str(author?.screen_name);
  const seconds = num(s?.created_timestamp);
  if (!s || !id || !/^\d{5,25}$/.test(id) || !handle || !/^[A-Za-z0-9_]{1,15}$/.test(handle) || seconds === null) return null;
  const all = obj(s.media)?.all;
  const first = Array.isArray(all) ? obj(all[0]) : null;
  const moving = first?.type === 'video' || first?.type === 'gif';
  const picture = first ? (moving ? first.thumbnail_url : first.url) : null;
  const views = num(s.views);
  return {
    id,
    authorHandle: handle,
    url: `https://x.com/${handle}/status/${id}`,
    text: typeof s.text === 'string' ? s.text.trim() : '',
    postedAt: new Date(seconds * 1000).toISOString(),
    views: views !== null && views > 0 ? views : null,
    likes: num(s.likes),
    reposts: num(s.reposts) ?? num(s.retweets),
    replies: num(s.replies),
    quotes: num(s.quotes),
    bookmarks: num(s.bookmarks),
    measuredAt: at.toISOString(),
    media: parseMedia(typeof picture === 'string' ? picture : null, moving),
    videoS: moving ? num(first?.duration) || null : null,
    videoUrl: moving && first ? videoCopy(first) : null,
    isAnswer: s.replying_to !== null && s.replying_to !== undefined,
  };
}

/** The account's own posts of one page: reposts and answers are left out. */
export function readPostsAnswer(raw: unknown, handle: string, at: Date): PostsReading {
  const answer = obj(raw);
  if (!answer || answer.code !== 200 || !Array.isArray(answer.results)) return { kind: 'trouble', reason: answer?.code === 404 ? 'посты не отдались' : answer ? `ответ ${String(answer.code)}` : 'непонятный ответ', refused: refusedBy(answer?.code) };
  const all = answer.results.flatMap((r) => readStatus(r, at) ?? []);
  return {
    kind: 'posts',
    posts: all.filter((p) => p.authorHandle.toLowerCase() === handle.toLowerCase() && !p.isAnswer).map(({ isAnswer: _, ...p }) => p),
    next: str(obj(answer.cursor)?.bottom),
    // A pinned post stands first whatever its age, so the last one says how far back the page goes.
    oldest: all.at(-1)?.postedAt ?? null,
  };
}

async function ask(path: string, base = config.postReadUrl): Promise<{ raw: unknown } | { reason: string; refused: boolean }> {
  try {
    const res = await fetch(`${base}${path}`, { headers: { 'user-agent': 'post-reader/1.0', accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (refusedBy(res.status)) {
      await res.body?.cancel().catch(() => undefined);
      return { reason: `ответ ${res.status}`, refused: true };
    }
    const raw: unknown = await res.json().catch(() => null);
    return raw === null && !res.ok ? { reason: `ответ ${res.status}`, refused: false } : { raw };
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err), refused: false };
  }
}

export async function askProfile(handle: string): Promise<ProfileReading> {
  const got = await ask(`/2/profile/${encodeURIComponent(handle)}`);
  return 'raw' in got ? readProfileAnswer(got.raw, handle) : { kind: 'trouble', ...got };
}

/** A repost the account made: the newest ones come with the second service's list. */
export interface Repost {
  id: string;
  originalId: string | null;
  originalHandle: string | null;
  at: string;
}

export interface SecondReading {
  profile: Profile;
  closed: boolean;
  postIds: string[];
  reposts: Repost[];
  /** When the service took its answer from X: it answers from its memory, often an hour old. */
  fetchedAt: string | null;
}

function repostOf(p: Record<string, unknown>): Repost | null {
  const id = str(p.tweetID);
  const text = String(p.text ?? '');
  if (!id || !/^\d{5,25}$/.test(id) || (!str(p.retweetURL) && !/^RT @/.test(text))) return null;
  const seconds = num(p.date_epoch);
  const at = seconds !== null ? seconds * 1000 : Date.parse(String(p.date ?? ''));
  if (!Number.isFinite(at)) return null;
  return {
    id,
    originalId: /\/status\/(\d{5,25})/.exec(String(p.retweetURL ?? ''))?.[1] ?? null,
    originalHandle: /^RT @([A-Za-z0-9_]{1,15}):/.exec(text)?.[1] ?? null,
    at: new Date(at).toISOString(),
  };
}

/** What the second service says about an account: who it is, which posts of its own are the newest and what it reposted. Views it does not know. */
export function readSecondAnswer(raw: unknown, handle: string): SecondReading | null {
  const user = obj(raw);
  if (!user || String(user.screen_name).toLowerCase() !== handle.toLowerCase()) return null;
  const same = readProfileAnswer({ code: 200, user: { screen_name: user.screen_name, name: user.name, avatar_url: user.profile_image_url, followers: user.followers_count, statuses: user.tweet_count, protected: user.protected } }, handle);
  if (same.kind !== 'profile' && same.kind !== 'closed') return null;
  const posts = (Array.isArray(user.latest_tweets) ? user.latest_tweets : []).map(obj);
  const fetched = num(user.fetched_on);
  return {
    profile: same.profile,
    closed: same.kind === 'closed',
    reposts: posts.flatMap((p) => (p && String(p.user_screen_name).toLowerCase() === handle.toLowerCase() ? (repostOf(p) ?? []) : [])),
    fetchedAt: fetched === null ? null : new Date(fetched * 1000).toISOString(),
    postIds: posts.flatMap((p) =>
      p && typeof p.tweetID === 'string' && /^\d{5,25}$/.test(p.tweetID) && !p.replyingTo && !p.retweetURL && !/^RT @/.test(String(p.text ?? '')) && String(p.user_screen_name).toLowerCase() === handle.toLowerCase() ? [p.tweetID] : [],
    ),
  };
}

/** What the operator is told when the list of posts came only from the second service. */
export function aroundNote(found: { whole: boolean; lagMinutes: number | null }): string {
  if (!found.whole) return 'новые посты сейчас не отдаются, цифры известных обновлены';
  const lag = found.lagMinutes !== null && found.lagMinutes >= 5 ? ` (его данные отстают на ${found.lagMinutes} мин)` : '';
  return `основной сервис не отдаёт ленту, она читается через запасной${lag}: новый пост может появиться с задержкой, а сделанный не через панель — потеряться`;
}

export async function askSecond(handle: string): Promise<SecondReading | null> {
  if (!config.profileReadUrl) return null;
  const got = await ask(`/${encodeURIComponent(handle)}?with_tweets=true`, config.profileReadUrl);
  return 'raw' in got ? readSecondAnswer(got.raw, handle) : null;
}

export async function askPosts(handle: string, cursor: string | null = null): Promise<PostsReading> {
  const got = await ask(`/2/profile/${encodeURIComponent(handle)}/statuses?count=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  return 'raw' in got ? readPostsAnswer(got.raw, handle, new Date()) : { kind: 'trouble', ...got };
}

/** The address of a post's video. Throws with the reason when it cannot be learned. */
export async function askBestVideo(postId: string): Promise<string> {
  if (!config.postReadUrl) throw new Error('Чтение постов по ссылке выключено (POST_READ_URL). Загрузите видео файлом.');
  const got = await ask(`/2/status/${encodeURIComponent(postId)}`);
  if (!('raw' in got)) throw new Error(`Пост сейчас не читается (${got.reason}). Попробуйте позже или загрузите видео файлом.`);
  const status = obj(got.raw)?.status;
  if (str(obj(status)?.id) !== postId) throw new Error('Пост не найден: он удалён, закрыт или сервис его не отдаёт.');
  const url = bestVideo(status);
  if (!url) throw new Error('В этом посте нет видео.');
  return url;
}

/** One post with its counts and its video. Null when it cannot be read now. */
/** One post, and what its answer says about the author: that comes even when the profile itself is not given. */
export async function askStatusOf(postId: string): Promise<{ post: ProfilePost; author: Profile | null } | null> {
  const got = await ask(`/2/status/${encodeURIComponent(postId)}`);
  if (!('raw' in got)) return null;
  const status = obj(got.raw)?.status;
  const post = readStatus(status, new Date());
  if (post?.id !== postId) return null;
  const { isAnswer: _, ...rest } = post;
  const author = readProfileAnswer({ code: 200, user: obj(status)?.author }, post.authorHandle);
  return { post: rest, author: author.kind === 'profile' ? author.profile : null };
}

export const askStatus = async (postId: string): Promise<ProfilePost | null> => (await askStatusOf(postId))?.post ?? null;
