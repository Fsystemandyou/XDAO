/**
 * "This post is taking off": a young post held against what the account's other posts had at the same age.
 * Not a forecast: it says what is already there, while the thread can still be continued.
 */
import { median, USUAL_NEEDS, USUAL_OVER, type Reading } from './ours';
import { tempoPerHour } from './tempo';

const HOUR_MS = 3_600_000;

export interface Rising {
  views: number;
  /** How old the post was at the reading. */
  hours: number;
  /** pace: against the other posts at the same age. usual: against all they gathered, when their first hours are not known. */
  by: 'pace' | 'usual';
  times: number;
  perHour: number;
}

/** After two days a post hardly reaches new readers. */
const YOUNG_HOURS = 48;
const TOO_EARLY_HOURS = 0.4;
/** The readings have stopped coming: nothing is known about now. */
const STALE_MS = 2 * HOUR_MS;
/** Twice the usual pace: the first hours of two ordinary posts differ by half and more. */
const PACE_TIMES = 2;
/** Fewer views than this are a handful of people. */
const NEEDS_VIEWS = 100;
/** A count growing slower than this share of itself an hour has had its time. */
const STILL_GROWS = 0.02;

/** Views at that age, between the two readings around it. Null when they are too far apart to say. */
export function viewsAt(readings: Reading[], postedAt: string, hours: number): number | null {
  const born = Date.parse(postedAt);
  let before = { h: 0, n: 0 };
  for (const r of readings) {
    if (r.views === null) continue;
    const h = (Date.parse(r.at) - born) / HOUR_MS;
    if (h < 0) continue;
    if (h < hours) {
      before = { h, n: Math.max(before.n, r.views) };
      continue;
    }
    if (h - before.h > Math.max(1.5, hours / 2)) return null;
    const n = Math.max(before.n, r.views);
    return h === before.h ? n : before.n + ((n - before.n) * (hours - before.h)) / (h - before.h);
  }
  return null;
}

export interface PostReadings {
  postedAt: string;
  /** Oldest first. */
  readings: Reading[];
}

/** `others`: the account's other posts, newest first. `usual`: what a post of the account gathers in the end. */
export function risingOf(post: PostReadings, others: PostReadings[], usual: number | null, now: Date): Rising | null {
  const last = post.readings.filter((r) => r.views !== null).at(-1);
  if (!last || now.getTime() - Date.parse(last.at) > STALE_MS) return null;
  const hours = (Date.parse(last.at) - Date.parse(post.postedAt)) / HOUR_MS;
  const views = last.views!;
  if (hours < TOO_EARLY_HOURS || hours > YOUNG_HOURS || views < NEEDS_VIEWS) return null;
  // With a single reading all there is has come since the post went out.
  const perHour = tempoPerHour(post.readings.flatMap((r) => (r.views === null ? [] : [{ at: r.at, views: r.views }]))) ?? Math.round(views / hours);
  if (perHour < views * STILL_GROWS) return null;

  const found = (by: Rising['by'], times: number): Rising => ({ views, hours: Math.round(hours * 10) / 10, by, times: Math.round(times * 10) / 10, perHour });
  const then = others.flatMap((o) => viewsAt(o.readings, o.postedAt, hours) ?? []).slice(0, USUAL_OVER);
  const base = then.length >= USUAL_NEEDS ? median(then) : null;
  if (base !== null && base > 0) {
    const times = views / base;
    // Far below what a post ends with, a doubled pace is still a small number.
    return times >= PACE_TIMES && (usual === null || views >= usual * 0.3) ? found('pace', times) : null;
  }
  if (usual === null || usual <= 0) return null;
  const times = views / usual;
  return times >= (hours <= 6 ? 1 : 1.5) && hours <= 24 ? found('usual', times) : null;
}
