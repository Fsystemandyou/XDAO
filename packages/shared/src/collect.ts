/**
 * Collection: what collector agents are asked to do and when.
 * Everything here is plain arithmetic over stored state, so it can be tested without a browser.
 */

export type SourceKind = 'account' | 'list' | 'search';
export type TaskKind = 'read_source' | 'remeasure' | 'search';
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed';

/** A post as an agent read it from the page, before it is stored. */
export interface RawPost {
  id: string;
  authorHandle: string;
  url: string;
  text: string;
  /** ISO timestamp. */
  postedAt: string;
  views: number | null;
  likes: number | null;
  reposts: number | null;
  replies: number | null;
}

export interface SourceInfo {
  id: number;
  kind: SourceKind;
  value: string;
  active: boolean;
  intervalMinutes: number;
  lastPlannedAt: string | null;
  /** True while a task for this source is queued or running. */
  hasOpenTask: boolean;
}

export interface CollectSettings {
  /** The niche's feed window: older posts are no longer re-measured. */
  windowHours: number;
  /** The niche's hit threshold. */
  minViews: number;
  /** Posts per re-measure task. */
  remeasureBatch: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Page an agent opens to read a source. */
export function sourceUrl(kind: SourceKind, value: string): string {
  switch (kind) {
    case 'account':
      return `https://x.com/${value.replace(/^@/, '')}`;
    case 'list':
      return `https://x.com/i/lists/${value}`;
    case 'search':
      return `https://x.com/search?q=${encodeURIComponent(value)}&f=live`;
  }
}

/** Checks a source value typed by the operator. Returns the cleaned value or an error message. */
export function validateSource(kind: SourceKind, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (kind === 'account') {
    const handle = value.replace(/^@/, '');
    return /^[A-Za-z0-9_]{1,15}$/.test(handle)
      ? { ok: true, value: handle }
      : { ok: false, error: 'Имя аккаунта: латиница, цифры и подчёркивание, до 15 знаков.' };
  }
  if (kind === 'list') {
    const id = /(\d{5,25})\/?$/.exec(value)?.[1];
    return id ? { ok: true, value: id } : { ok: false, error: 'Нужен номер списка или ссылка на него.' };
  }
  return value.length >= 2 && value.length <= 200
    ? { ok: true, value }
    : { ok: false, error: 'Поисковый запрос: от 2 до 200 знаков.' };
}

/** Sources that should get a new read task now. */
export function dueSources(sources: SourceInfo[], now: Date): number[] {
  return sources
    .filter((s) => {
      if (!s.active || s.hasOpenTask) return false;
      if (!s.lastPlannedAt) return true;
      return now.getTime() - Date.parse(s.lastPlannedAt) >= s.intervalMinutes * MINUTE_MS;
    })
    .map((s) => s.id);
}

/**
 * How often a post is re-measured, by age. Young posts move fast, so they are
 * measured more often; null means "stop measuring".
 */
export function remeasureEveryMinutes(ageHours: number, windowHours: number): number | null {
  if (ageHours < 0 || ageHours > windowHours) return null;
  if (ageHours < 6) return 20;
  if (ageHours < 12) return 30;
  return 60;
}

export interface MeasuredPost {
  postId: string;
  postedAt: string;
  /** Last time its views were read; null if never. */
  lastMeasuredAt: string | null;
  /** Latest view count; null if never read. */
  views: number | null;
  /** Likes the feed showed for it; null if unknown. */
  likes?: number | null;
  /** Last time its page was queued for opening, whether or not views came back. */
  lastTriedAt?: string | null;
}

/**
 * How many views to expect behind one like, for deciding which posts are worth opening.
 * X shows views only on a post's own page, likes everywhere. On the posts looked at when
 * this was written a like stood for about 90 views; the guess is set higher on purpose,
 * so that a post is opened too early rather than missed.
 */
export const VIEWS_PER_LIKE_GUESS = 150;

/**
 * Posts whose page should be opened now to read their view count.
 *
 * A post with known views is tracked while it is young (it may still take off) or once
 * it has reached a tenth of the hit threshold; the rest are not worth an agent's time.
 * A post whose views were never read is judged by the likes the feed showed: it is opened
 * when its likes suggest a tenth of the threshold, a young post already at a quarter of
 * that, and a young post with unknown likes once. The busiest posts come first so that a
 * short batch covers what matters.
 */
export function dueRemeasures(posts: MeasuredPost[], now: Date, settings: CollectSettings): string[] {
  const trackFloor = settings.minViews / 10;
  const likesFloor = trackFloor / VIEWS_PER_LIKE_GUESS;
  const due: { postId: string; weight: number }[] = [];

  for (const post of posts) {
    const ageHours = (now.getTime() - Date.parse(post.postedAt)) / HOUR_MS;
    const every = remeasureEveryMinutes(ageHours, settings.windowHours);
    if (every === null) continue;

    const since = (iso: string | null | undefined) => (iso ? now.getTime() - Date.parse(iso) : Infinity);
    // Never queue the same page more often than its interval, even if nothing came back.
    const waited = Math.min(since(post.lastMeasuredAt), since(post.lastTriedAt));
    if (waited < every * MINUTE_MS) continue;

    if (post.views === null) {
      const likes = post.likes ?? null;
      const young = ageHours < 3;
      const worth = likes === null ? young : likes >= likesFloor || (young && likes >= likesFloor / 4);
      if (worth) due.push({ postId: post.postId, weight: (likes ?? 0) * VIEWS_PER_LIKE_GUESS });
      continue;
    }

    if (ageHours >= 3 && post.views < trackFloor) continue;
    due.push({ postId: post.postId, weight: post.views });
  }

  return due.sort((a, b) => b.weight - a.weight).map((p) => p.postId);
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += Math.max(1, size)) out.push(items.slice(i, i + size));
  return out;
}

/** Plain-language explanation of an account status for the operator. */
export function accountStatusHint(status: 'active' | 'paused' | 'logged_out' | 'limited', handle: string): string {
  switch (status) {
    case 'active':
      return 'Работает.';
    case 'paused':
      return 'На паузе. Нажмите «Возобновить», чтобы агент продолжил.';
    case 'logged_out':
      return `Нужен вход. На сервере выполните: npm run agent:login -- ${handle}`;
    case 'limited':
      return 'X ограничил аккаунт или показал проверку. Агент остановлен. Откройте X под этим аккаунтом, разберитесь и нажмите «Возобновить».';
  }
}
