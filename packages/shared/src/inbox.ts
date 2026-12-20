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
/** No post has more: a bigger number is a mistake of the collector, and the database would refuse it. */
const MOST_VIEWS = 1e12;
/** X's longest posts have 25 thousand characters. What is longer is not a post, and it would go whole into every question to a model. */
export const INBOX_TEXT_CHARS = 30_000;
/** More posts than this in one file are not read: it is stored in one piece, and the dispatcher would stand still meanwhile. */
export const INBOX_FILE_POSTS = 2000;

/** A counter: a whole number from zero up. Null for anything else, a fraction is rounded. */
function asCount(value: unknown): number | null {
  const n = asNumber(value);
  return n === null || n < 0 || n > MOST_VIEWS ? null : Math.round(n);
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const digits = value.replace(/[\s,]/g, '');
    // "1.234" may be a thousand and more or one and a bit: written as words it is not guessed at.
    return /^\d+(\.0+)?$/.test(digits) ? Number(digits) : null;
  }
  return null;
}

function pick(item: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) if (item[name] !== undefined && item[name] !== null) return item[name];
  return undefined;
}

// No control characters: the database refuses a zero byte, and one such address would send the whole file to bad/.
const X_PICTURE = /^https:\/\/[a-z0-9-]+\.twimg\.com\/[^\s\u0000-\u001f\u007f]{1,600}$/i;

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
  // Empty lines at the start are dropped first: left to the pattern below, a long run of them takes minutes to try.
  const plain = text.replace(/\r\n/g, '\n').replace(/^\s+/, '');
  const header = new RegExp(`^(?:[^\\n]*\\n){0,2}@${handle}\\n(?:Follow(?:ing)?\\n)?(?:(?:Fan|Parody|Commentary) account\\n)?`, 'i').exec(plain);
  if (!header) return { text, cut: false };
  const body = plain.slice(header[0].length);
  // A post of a picture alone begins with the date at once.
  const end = FOOTER.exec('\n' + body);
  return { text: (end ? ('\n' + body).slice(0, end.index) : body).trim(), cut: !end };
}

/**
 * When the views were measured, in milliseconds. A time written without a zone is taken as UTC, whatever
 * the clock of this server shows: read as local time it would move the measure by hours and spoil the tempo.
 * A bare number is the count of seconds or milliseconds since 1970.
 */
export function measuredTime(raw: unknown): number {
  if (typeof raw === 'number') return raw > 1e11 ? raw : raw * 1000;
  if (typeof raw !== 'string') return NaN;
  const text = raw.trim();
  if (/^\d{10}$|^\d{13}$/.test(text)) return measuredTime(Number(text));
  const zoneless = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  return Date.parse(zoneless ? `${text.replace(' ', 'T')}Z` : text);
}

/** A clock that runs a little ahead is no mistake yet. */
const AHEAD_MS = 10 * 60_000;

function parseOne(item: unknown, index: number, now: number): { post?: RawPost; error?: string } {
  const where = `пост ${index + 1}`;
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return { error: `${where}: не объект` };
  const obj = item as Record<string, unknown>;

  const rawUrl = pick(obj, 'url', 'link');
  const parsed = typeof rawUrl === 'string' ? parsePostUrl(rawUrl) : null;
  if (!parsed) return { error: `${where}: нет или не разобрана ссылка на пост (url)` };

  const rawText = pick(obj, 'text', 'full_text', 'fullText');
  // The database cannot hold the zero character, and one such post would keep the whole file from being stored.
  const own = postOwnText(typeof rawText === 'string' ? rawText.replace(/\u0000/g, '') : '', parsed.handle);
  const text = own.text.slice(0, INBOX_TEXT_CHARS);
  const cut = own.cut || own.text.length > INBOX_TEXT_CHARS;
  if (text.trim() === '') return { error: `${where} (${parsed.url}): пустой текст (text)` };

  const views = asCount(pick(obj, 'views', 'view_count', 'viewCount'));
  if (views === null) return { error: `${where} (${parsed.url}): нет числа просмотров (views)` };

  const rawMeasured = pick(obj, 'views_at', 'viewsAt', 'measured_at', 'measuredAt');
  const measuredMs = measuredTime(rawMeasured);
  if (!Number.isFinite(measuredMs) || Math.abs(measuredMs) > Date.UTC(2200, 0)) return { error: `${where} (${parsed.url}): нет или не разобрано время замера просмотров (views_at)` };

  const postedMs = postTimeFromId(parsed.postId);
  if (postedMs === null) return { error: `${where} (${parsed.url}): из ссылки не читается время публикации` };
  if (measuredMs < postedMs - AHEAD_MS) return { error: `${where} (${parsed.url}): время замера просмотров (views_at) раньше публикации поста` };
  // A measure dated tomorrow would stay "the latest" for ever: the views of the post would freeze in the feed and
  // nothing would read it again. It cannot have been taken after it came here, so the time it came is used.
  const early = measuredMs > now + AHEAD_MS;
  const measuredAt = new Date(early ? now : measuredMs).toISOString();

  const mediaUrl = pick(obj, 'media_url', 'mediaUrl', 'image', 'media');
  // X's own pictures are asked for in a small size, and the cover of a video is known by its address.
  // Only X's picture servers: the panel shows the picture, and the operator's browser would open any other address by itself.
  const media = typeof mediaUrl === 'string' ? (parseMedia(mediaUrl, false) ?? (X_PICTURE.test(mediaUrl) ? ({ kind: 'image', url: mediaUrl } as const) : null)) : null;

  const videoS = Number(pick(obj, 'video_s', 'videoS'));

  const likes = asCount(pick(obj, 'likes', 'like_count'));
  const reposts = asCount(pick(obj, 'reposts', 'retweets', 'repost_count'));
  const replies = asCount(pick(obj, 'replies', 'reply_count'));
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
      measuredAt,
      media,
      ...(videoS > 0 && videoS < 86_400 ? { videoS } : {}),
    },
    ...(early ? { error: `${where} (${parsed.url}): время замера просмотров (views_at) из будущего, взято время приёма. Проверьте часы и часовой пояс сборщика` } : {}),
  };
}

/** Which new posts the intake takes. Zero switches a check off. */
export interface IntakeRule {
  /** A new post older than this, counted to the moment its views were read, is not taken. */
  maxAgeDays: number;
  /** A new post with fewer views is not taken: a later file with more views brings it in. */
  minViews: number;
}

export interface IntakeSplit {
  taken: RawPost[];
  /** New posts left out as too old. */
  old: number;
  /** New posts left out for too few views. */
  few: number;
}

/**
 * Leaves out the new posts that cannot become a hit: old ones (the tempo is read in the first hours)
 * and those almost nobody has seen. A post already in the panel is always taken: its new views count.
 */
export function splitForIntake(posts: RawPost[], known: ReadonlySet<string>, rule: IntakeRule, now = Date.now()): IntakeSplit {
  const split: IntakeSplit = { taken: [], old: 0, few: 0 };
  for (const post of posts) {
    if (!known.has(post.id)) {
      const ageMs = (post.measuredAt ? Date.parse(post.measuredAt) : now) - Date.parse(post.postedAt);
      if (rule.maxAgeDays > 0 && ageMs > rule.maxAgeDays * 86_400_000) {
        split.old++;
        continue;
      }
      if (rule.minViews > 0 && (post.views ?? 0) < rule.minViews) {
        split.few++;
        continue;
      }
    }
    split.taken.push(post);
  }
  return split;
}

/** Turns the parsed JSON of one inbox file into posts and a list of what was skipped. */
export function parseInboxFile(raw: unknown, now = Date.now()): InboxParse {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { posts?: unknown }).posts)
      ? (raw as { posts: unknown[] }).posts
      : null;
  if (!list) return { posts: [], errors: ['файл должен быть списком постов или объектом с полем "posts"'] };

  const posts: RawPost[] = [];
  const errors: string[] = [];
  list.slice(0, INBOX_FILE_POSTS).forEach((item, i) => {
    // Whatever is in one item, the rest of the file is still read.
    try {
      const { post, error } = parseOne(item, i, now);
      if (post) posts.push(post);
      if (error) errors.push(error);
    } catch (err) {
      errors.push(`пост ${i + 1}: не разобран (${err instanceof Error ? err.message : String(err)})`);
    }
  });
  if (list.length > INBOX_FILE_POSTS) errors.push(`в файле ${list.length} постов, прочитаны первые ${INBOX_FILE_POSTS}: остальные пришлите отдельными файлами`);
  return { posts, errors };
}
