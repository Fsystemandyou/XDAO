/**
 * The team's accounts on one day: who posted since midnight and what those posts gathered, who skipped it, and the
 * filters and orders the list is looked at with. Midnight is that of the report's time zone, not of the browser.
 */
import { MEASURES, type AccountPost, type Measure, type OwnAccount } from './ours';

const HOUR_MS = 3_600_000;

type Clock = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function clockIn(at: Date, timeZone: string): Clock {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour') % 24, minute: n('minute'), second: n('second') };
}

/** How far the zone's clock is ahead of UTC at that moment. */
function offsetAt(at: Date, timeZone: string): number {
  const c = clockIn(at, timeZone);
  return Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The moment the day `now` falls on began in that time zone. */
export function dayStartIn(now: Date, timeZone: string): Date {
  const c = clockIn(now, timeZone);
  const midnight = Date.UTC(c.year, c.month - 1, c.day);
  // Taken twice: on a day the clocks move, midnight's offset is not the one of now.
  const first = midnight - offsetAt(now, timeZone);
  return new Date(midnight - offsetAt(new Date(first), timeZone));
}

/** What an account posted since midnight. */
export interface OwnDay {
  posts: number;
  /** When each was posted, oldest first. */
  at: string[];
  /** The posts together; null when none of them has that count yet. */
  totals: Record<Measure, number | null>;
  /** The most views one of them has. */
  best: number | null;
  /** Reposts since midnight, and whose posts they were (each once, @ left out). */
  reposts: number;
  repostOf: string[];
}

export function dayOf(posts: AccountPost[], from: Date, reposts: { at: string; of: string | null }[] = []): OwnDay {
  const today = posts.filter((p) => Date.parse(p.postedAt) >= from.getTime()).sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  const sum = (m: Measure) => {
    const known = today.flatMap((p) => (p.measures[m].now === null ? [] : [p.measures[m].now!]));
    return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
  };
  const views = today.flatMap((p) => (p.measures.views.now === null ? [] : [p.measures.views.now]));
  const reposted = reposts.filter((r) => Date.parse(r.at) >= from.getTime()).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return {
    reposts: reposted.length,
    repostOf: [...new Set(reposted.flatMap((r) => (r.of ? [r.of] : [])))],
    posts: today.length,
    at: today.map((p) => p.postedAt),
    totals: Object.fromEntries(MEASURES.map((m) => [m, sum(m)])) as OwnDay['totals'],
    best: views.length > 0 ? Math.max(...views) : null,
  };
}

/* ---------- looking at the list ---------- */

/** The moment the day before the one `dayFrom` begins began. */
export const yesterdayStartIn = (dayFrom: Date, timeZone: string): Date => dayStartIn(new Date(dayFrom.getTime() - 1), timeZone);

/** Posts from `from` up to, not including, `to`. */
export const postsBetween = (posts: AccountPost[], from: Date, to: Date): number =>
  posts.filter((p) => Date.parse(p.postedAt) >= from.getTime() && Date.parse(p.postedAt) < to.getTime()).length;

/** Which accounts to show. skipped: readable, but nothing posted today. broken: cannot be read. */
export const OURS_SHOW = ['all', 'posted', 'postedYesterday', 'skipped', 'skippedYesterday', 'quiet', 'broken'] as const;
export type OursShow = (typeof OURS_SHOW)[number];

export const OURS_ORDER = ['added', 'last', 'oldest', 'today', 'todayViews', 'followers', 'followersDay', 'viewsDay', 'name'] as const;
export type OursOrder = (typeof OURS_ORDER)[number];

/** Its posts can be read, so a day without one is a day skipped. */
export const readable = (a: OwnAccount) => a.state === 'active' || a.state === 'quiet';

export function oursIs(a: OwnAccount, show: OursShow): boolean {
  switch (show) {
    case 'all':
      return true;
    case 'posted':
      return a.today.posts > 0;
    case 'postedYesterday':
      return (a.yesterday ?? 0) > 0;
    case 'skipped':
      return readable(a) && a.today.posts === 0;
    case 'skippedYesterday':
      // One added only today had no yesterday to skip.
      return readable(a) && a.yesterday === 0;
    case 'quiet':
      return a.state === 'quiet';
    case 'broken':
      return a.state === 'closed' || a.state === 'missing' || a.trouble !== null;
  }
}

export const oursCounts = (accounts: OwnAccount[]): Record<OursShow, number> =>
  Object.fromEntries(OURS_SHOW.map((s) => [s, accounts.filter((a) => oursIs(a, s)).length])) as Record<OursShow, number>;

/** By the handle or the name, the "@" and the case do not matter. */
export function oursFound(a: OwnAccount, query: string): boolean {
  const q = query.trim().replace(/^@/, '').toLowerCase();
  return q === '' || a.handle.toLowerCase().includes(q) || (a.name?.toLowerCase().includes(q) ?? false);
}

const time = (at: string | null) => (at === null ? null : Date.parse(at));

/** Highest first, the unknown last; the ties keep the order the accounts were added in. */
const byDesc = (get: (a: OwnAccount) => number | null) => (a: OwnAccount, b: OwnAccount) => (get(b) ?? -Infinity) - (get(a) ?? -Infinity);

export function oursOrdered(accounts: OwnAccount[], order: OursOrder): OwnAccount[] {
  const list = [...accounts];
  switch (order) {
    case 'added':
      return list;
    case 'last':
      return list.sort(byDesc((a) => time(a.lastPostAt)));
    case 'oldest':
      // Longest without a post first; one with none at all is the longest.
      return list.sort((a, b) => (time(a.lastPostAt) ?? -Infinity) - (time(b.lastPostAt) ?? -Infinity));
    case 'today':
      return list.sort((a, b) => b.today.posts - a.today.posts || (b.today.totals.views ?? -1) - (a.today.totals.views ?? -1));
    case 'todayViews':
      return list.sort(byDesc((a) => a.today.totals.views));
    case 'followers':
      return list.sort(byDesc((a) => a.followers.now));
    case 'followersDay':
      return list.sort(byDesc((a) => a.followers.day));
    case 'viewsDay':
      return list.sort(byDesc((a) => a.totals.views.gain));
    case 'name':
      return list.sort((a, b) => a.handle.toLowerCase().localeCompare(b.handle.toLowerCase()));
  }
}

/** All the accounts on the day. `readable`: of how many a post was to be expected. */
export interface OursDaySum {
  accounts: number;
  readable: number;
  posted: number;
  skipped: number;
  posts: number;
  reposts: number;
  totals: Record<Measure, number | null>;
}

export function oursDaySum(accounts: OwnAccount[]): OursDaySum {
  const sum = (m: Measure) => {
    const known = accounts.flatMap((a) => (a.today.totals[m] === null ? [] : [a.today.totals[m]!]));
    return known.length > 0 ? known.reduce((x, y) => x + y, 0) : null;
  };
  return {
    accounts: accounts.length,
    readable: accounts.filter(readable).length,
    posted: accounts.filter((a) => a.today.posts > 0).length,
    skipped: accounts.filter((a) => oursIs(a, 'skipped')).length,
    posts: accounts.reduce((n, a) => n + a.today.posts, 0),
    reposts: accounts.reduce((n, a) => n + a.today.reposts, 0),
    totals: Object.fromEntries(MEASURES.map((m) => [m, sum(m)])) as OursDaySum['totals'],
  };
}

/** "today", "yesterday" or neither, by the start of today. */
export function dayWord(at: string, from: string): 'today' | 'yesterday' | null {
  const t = Date.parse(at);
  const start = Date.parse(from);
  if (t >= start) return 'today';
  // Near enough: on the night the clocks move the line is an hour off.
  return t >= start - 24 * HOUR_MS ? 'yesterday' : null;
}
