/**
 * What an account's posts gained, period by period: by the hour over the last day, by the day since it came into the
 * panel. A period's gain is what each post's count rose by from its last reading before to its last one inside;
 * a post that came out inside the window starts from nothing.
 */
import { dayStartIn } from './oursday';

const HOUR_MS = 3_600_000;

/** One reading of a post: the last one of its hour or day is enough. `at` is when, or the start of its period. */
export interface GrowthPoint {
  postId: string;
  at: number;
  views: number | null;
  likes: number | null;
}

export interface GrowthBar {
  /** When the period began. */
  at: string;
  /** Null: no reading of any post in that period, so its growth went to the next one that has readings. */
  views: number | null;
  likes: number | null;
  /** Posts that came out in it. */
  posts: number;
  /** How many periods the gain covers: more than one after periods without readings. */
  span: number;
}

export interface AccountGrowth {
  /** When the account came into the panel. */
  added: string;
  /** The last 24 hours, by the hour, the current hour last. */
  hourly: GrowthBar[];
  /** By the day of the report's time zone, from the day it was added to today. */
  daily: GrowthBar[];
  timeZone: string;
}

type Key = 'views' | 'likes';
const KEYS: Key[] = ['views', 'likes'];

/** Which period a moment falls in; -1 before the first. */
function periodOf(at: number, starts: number[]): number {
  if (at < starts[0]!) return -1;
  let i = starts.length - 1;
  while (starts[i]! > at) i--;
  return i;
}

/**
 * `starts`: the beginnings of the periods, oldest first; the last one runs to now. `posted`: when each post came out.
 * Counts only rise here: a service that answers from its memory must not turn growth negative.
 */
export function growthBars(points: GrowthPoint[], posted: Map<string, number>, starts: number[]): GrowthBar[] {
  const gains = starts.map(() => ({ views: 0, likes: 0 }));
  const measured = starts.map(() => false);
  const byPost = new Map<string, GrowthPoint[]>();
  for (const p of points) byPost.set(p.postId, [...(byPost.get(p.postId) ?? []), p]);
  for (const [postId, list] of byPost) {
    list.sort((a, b) => a.at - b.at);
    const born = posted.get(postId);
    // Out inside the window: everything it has is growth. Older: its first reading is where it stood.
    const fresh = born !== undefined && born >= starts[0]!;
    const last: Record<Key, number | null> = { views: fresh ? 0 : null, likes: fresh ? 0 : null };
    for (const p of list) {
      const i = periodOf(p.at, starts);
      if (i >= 0) measured[i] = true;
      for (const k of KEYS) {
        const v = p[k];
        if (v === null) continue;
        const before = last[k];
        if (before === null || v <= before) {
          last[k] = before === null ? v : before;
          continue;
        }
        if (i >= 0) gains[i]![k] += v - before;
        last[k] = v;
      }
    }
  }
  const posts = starts.map(() => 0);
  for (const at of posted.values()) {
    const i = periodOf(at, starts);
    if (i >= 0) posts[i]!++;
  }
  let since = -1;
  return starts.map((at, i) => {
    const bar: GrowthBar = { at: new Date(at).toISOString(), views: null, likes: null, posts: posts[i]!, span: 1 };
    if (measured[i]) {
      bar.views = gains[i]!.views;
      bar.likes = gains[i]!.likes;
      bar.span = since < 0 ? 1 : i - since;
      since = i;
    }
    return bar;
  });
}

/** The starts of the last 24 hours, the current one last. */
export function hourStarts(now: Date): number[] {
  const hour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  return Array.from({ length: 24 }, (_, i) => hour - (23 - i) * HOUR_MS);
}

/** The starts of the days from the one `from` falls on to today, in that time zone. At most `most` days. */
export function dayStarts(from: Date, now: Date, timeZone: string, most = 400): number[] {
  const starts = [dayStartIn(now, timeZone).getTime()];
  const first = dayStartIn(from, timeZone).getTime();
  while (starts[0]! > first && starts.length < most) starts.unshift(dayStartIn(new Date(starts[0]! - 1), timeZone).getTime());
  return starts;
}

/** The date a moment falls on in that time zone, "2026-12-21". */
export const localDate = (at: number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** The bars of a period together. */
export function growthSum(bars: GrowthBar[], key: Key): { total: number | null; best: GrowthBar | null; measured: number } {
  const known = bars.filter((b) => b[key] !== null);
  if (known.length === 0) return { total: null, best: null, measured: 0 };
  return {
    total: known.reduce((n, b) => n + b[key]!, 0),
    best: known.reduce((top, b) => (b[key]! > top[key]! ? b : top)),
    measured: known.length,
  };
}
