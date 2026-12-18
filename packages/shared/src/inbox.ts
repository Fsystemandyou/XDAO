import { parseMedia, type RawPost } from './collect';
import { parsePostUrl, postTimeFromId } from './postUrl';

/**
 * Posts an outside collector drops into the inbox folder, as a JSON file. The panel reads the
 * public post data and runs its usual pipeline on it; it never collects anything itself.
 *
 * The file is either an array of posts or an object with a "posts" array. Per post:
 *   url        required — the link to the post; author and time of posting are read from it
 *   text       required — the full, uncut text
 *   views      required — a number; without it a post cannot become a залёт
 *   views_at   required — when the views were measured (ISO time); the tempo is read from it
 *   likes, reposts, replies   optional numbers
 *   media_url  optional — a link to its picture or a still of its video
 */
export interface InboxParse {
  posts: RawPost[];
  /** One line per skipped item, saying which and why. */
  errors: string[];
}

/** From this many views on, zero likes, reposts and replies together are taken as "not counted". */
const UNCOUNTED_FROM = 1000;

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const n = Number(value.replace(/[\s,]/g, ''));
    return value.trim() !== '' && Number.isFinite(n) ? n : null;
  }
  return null;
}

function pick(item: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) if (item[name] !== undefined && item[name] !== null) return item[name];
  return undefined;
}

/** "5:15 PM · Dec 16, 2026" and everything X prints under it, with the player's clock and "Last edited" above it if they were there. */
const FOOTER = /(?:\n\d{1,2}:\d{2}(?:\s*\/\s*\d{1,2}:\d{2})?)?(?:\nLast edited)?\n\d{1,2}:\d{2}\s[AP]M\s·\s[A-Z][a-z]{2}\s\d{1,2},\s\d{4}(?:\n[\s\S]*)?$/;

/**
 * A text copied off the page together with what surrounds it: the author's name, "Follow", X's label
 * of a fan or parody account, and at
 * the end the date, the counters and "Reply". Only the post's own words are kept. Without the date
 * at the end the copy stopped halfway, so such a text is marked as cut.
 * The author's name above the handle may be missing: a collector may drop it and keep the rest.
 * A text that does not begin with the author's header is left exactly as it came.
 */
export function postOwnText(text: string, handle: string): { text: string; cut: boolean } {
  const plain = text.replace(/\r\n/g, '\n');
  const header = new RegExp(`^\\s*(?:[^\\n]*\\n){0,2}@${handle}\\n(?:Follow(?:ing)?\\n)?(?:(?:Fan|Parody|Commentary) account\\n)?`, 'i').exec(plain);
  if (!header) return { text, cut: false };
  const body = plain.slice(header[0].length);
  // A post of a picture alone begins with the date at once.
  const end = FOOTER.exec('\n' + body);
  return { text: (end ? ('\n' + body).slice(0, end.index) : body).trim(), cut: !end };
}

function parseOne(item: unknown, index: number): { post?: RawPost; error?: string } {
  const where = `пост ${index + 1}`;
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return { error: `${where}: не объект` };
  const obj = item as Record<string, unknown>;

  const rawUrl = pick(obj, 'url', 'link');
  const parsed = typeof rawUrl === 'string' ? parsePostUrl(rawUrl) : null;
  if (!parsed) return { error: `${where}: нет или не разобрана ссылка на пост (url)` };

  const rawText = pick(obj, 'text', 'full_text', 'fullText');
  const { text, cut } = postOwnText(typeof rawText === 'string' ? rawText : '', parsed.handle);
  if (text.trim() === '') return { error: `${where} (${parsed.url}): пустой текст (text)` };

  const views = asNumber(pick(obj, 'views', 'view_count', 'viewCount'));
  if (views === null) return { error: `${where} (${parsed.url}): нет числа просмотров (views)` };

  const rawMeasured = pick(obj, 'views_at', 'viewsAt', 'measured_at', 'measuredAt');
  const measuredMs = typeof rawMeasured === 'string' || typeof rawMeasured === 'number' ? Date.parse(String(rawMeasured)) : NaN;
  if (Number.isNaN(measuredMs)) return { error: `${where} (${parsed.url}): нет или не разобрано время замера просмотров (views_at)` };

  const postedMs = postTimeFromId(parsed.postId);
  if (postedMs === null) return { error: `${where} (${parsed.url}): из ссылки не читается время публикации` };

  const mediaUrl = pick(obj, 'media_url', 'mediaUrl', 'image', 'media');
  // X's own pictures are asked for in a small size, and the cover of a video is known by its address.
  const media =
    typeof mediaUrl === 'string' && /^https?:\/\//.test(mediaUrl) ? (parseMedia(mediaUrl, false) ?? ({ kind: 'image', url: mediaUrl } as const)) : null;

  const likes = asNumber(pick(obj, 'likes', 'like_count'));
  const reposts = asNumber(pick(obj, 'reposts', 'retweets', 'repost_count'));
  const replies = asNumber(pick(obj, 'replies', 'reply_count'));
  // A post people have seen a thousand times has some answer to it: three zeros mean nobody counted.
  const uncounted = views >= UNCOUNTED_FROM && likes === 0 && reposts === 0 && replies === 0;

  return {
    post: {
      id: parsed.postId,
      authorHandle: parsed.handle,
      url: parsed.url,
      text,
      ...(cut ? { textCut: true } : {}),
      postedAt: new Date(postedMs).toISOString(),
      views,
      likes: uncounted ? null : likes,
      reposts: uncounted ? null : reposts,
      replies: uncounted ? null : replies,
      measuredAt: new Date(measuredMs).toISOString(),
      media,
    },
  };
}

/** Turns the parsed JSON of one inbox file into posts and a list of what was skipped. */
export function parseInboxFile(raw: unknown): InboxParse {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { posts?: unknown }).posts)
      ? (raw as { posts: unknown[] }).posts
      : null;
  if (!list) return { posts: [], errors: ['файл должен быть списком постов или объектом с полем "posts"'] };

  const posts: RawPost[] = [];
  const errors: string[] = [];
  list.forEach((item, i) => {
    const { post, error } = parseOne(item, i);
    if (post) posts.push(post);
    if (error) errors.push(error);
  });
  return { posts, errors };
}
