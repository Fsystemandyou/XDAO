/**
 * The team's own accounts: what their posts gather, how it grows, and how a post did against the account's usual one.
 * Plain arithmetic over stored readings, testable without a database.
 */
import type { NicheMark } from './accountniche';
import type { PostMedia } from './collect';
import type { Learned } from './learned';
import type { OwnDay } from './oursday';
import type { AccountGrowth } from './oursgrowth';
import type { Picture } from './picture';
import type { Rising } from './rising';
import { looksRounded, tempoPerHour } from './tempo';

const HOUR_MS = 3_600_000;

export const MEASURES = ['views', 'likes', 'reposts', 'replies', 'quotes', 'bookmarks'] as const;
export type Measure = (typeof MEASURES)[number];

/** One reading of a post's counters. Null: the source did not say. */
export type Reading = { at: string } & Record<Measure, number | null>;

/** A count and what it gained; `hours` is the span the gain was made over. */
export interface Grown {
  now: number | null;
  gain: number | null;
  hours: number | null;
}

/** A reading may be this much younger than a whole day and still stand for "a day ago". */
const SLACK_MS = 2 * HOUR_MS;

/**
 * What a counter gained over the last day. Counted from the newest reading that is a day old; a post younger than a
 * day started from nothing, so all it has is its gain; otherwise from the oldest reading there is, and `hours` says
 * how long ago that was. Views do not fall: a service that answers from its memory must not turn growth negative.
 */
export function growth(readings: Reading[], measure: Measure, postedAt: string, lookbackHours = 24): Grown {
  const all = readings
    .flatMap((r) => (r[measure] === null ? [] : [{ t: Date.parse(r.at), n: r[measure] }]))
    .filter((r) => Number.isFinite(r.t))
    .sort((a, b) => a.t - b.t);
  // "4.8M" of a feed beside exact counts says less than they do.
  const exact = measure === 'views' ? all.filter((r) => !looksRounded(r.n)) : all;
  const known = exact.length > 0 ? exact : all;
  const last = known.at(-1);
  if (!last) return { now: null, gain: null, hours: null };
  const top = (upTo: number) => known.reduce((max, r) => (r.t <= upTo ? Math.max(max, r.n) : max), 0);
  const now = measure === 'views' ? top(last.t) : last.n;

  const since = last.t - lookbackHours * HOUR_MS;
  const born = Date.parse(postedAt);
  const span = (from: number) => Math.round((last.t - from) / (HOUR_MS / 10)) / 10;
  if (born >= since - SLACK_MS) return { now, gain: now, hours: span(born) };
  const old = known.filter((r) => r.t <= since + SLACK_MS).at(-1);
  const base = old ?? known[0]!;
  if (base.t === last.t) return { now, gain: null, hours: null };
  return { now, gain: now - (measure === 'views' ? top(base.t) : base.n), hours: span(base.t) };
}

export const growthOfAll = (readings: Reading[], postedAt: string): Record<Measure, Grown> =>
  Object.fromEntries(MEASURES.map((m) => [m, growth(readings, m, postedAt)])) as Record<Measure, Grown>;

/** Several posts together. The gain is of those that have one. */
export function addUp(posts: Grown[]): Grown {
  const known = posts.filter((p) => p.now !== null);
  const grown = known.filter((p) => p.gain !== null);
  return {
    now: known.length > 0 ? known.reduce((sum, p) => sum + p.now!, 0) : null,
    gain: grown.length > 0 ? grown.reduce((sum, p) => sum + p.gain!, 0) : null,
    hours: grown.length > 0 ? Math.max(...grown.map((p) => p.hours ?? 0)) : null,
  };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Counts of one account are small, and "3k" twice in a row hides its growth: 2 599, 14.5k, 1.72M. */
export function fineNumber(n: number): string {
  const abs = Math.abs(n);
  const cut = (x: number, digits: number) => x.toFixed(digits).replace(/\.?0+$/, '');
  if (abs < 10_000) return String(Math.round(n)).replace(/(\d)(?=\d{3}$)/, '$1\u00a0');
  return abs < 999_950 ? `${cut(n / 1000, 1)}k` : `${cut(n / 1_000_000, 2)}M`;
}

/* ---------- how a post did ---------- */

/** hit: many times the usual. early: too young to judge. unknown: nothing to compare with. */
export type PostVerdict = 'hit' | 'good' | 'usual' | 'low' | 'early' | 'unknown';

/** Fewer posts than this do not make a "usual". */
export const USUAL_NEEDS = 5;
/** The usual is taken over the account's last posts, not over its whole life. */
export const USUAL_OVER = 30;
/** Most views come in the first days; a younger post is compared only when it is ahead already. */
export const RIPE_HOURS = 48;

/** The middle post of the account: only those old enough to have gathered theirs, without the one being judged. */
export function usualViews(posts: { postId: string; postedAt: string; views: number | null }[], except: string | null, now: Date): number | null {
  const ripe = posts
    .filter((p) => p.postId !== except && p.views !== null && now.getTime() - Date.parse(p.postedAt) >= RIPE_HOURS * HOUR_MS)
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
    .slice(0, USUAL_OVER)
    .map((p) => p.views!);
  return ripe.length >= USUAL_NEEDS ? median(ripe) : null;
}

export function verdictOf(views: number | null, usual: number | null, ageHours: number): { times: number | null; verdict: PostVerdict } {
  if (views === null || usual === null || usual <= 0) return { times: null, verdict: 'unknown' };
  const times = Math.round((views / usual) * 100) / 100;
  if (times >= 3) return { times, verdict: 'hit' };
  if (times >= 1.3) return { times, verdict: 'good' };
  if (ageHours < RIPE_HOURS) return { times, verdict: 'early' };
  return { times, verdict: times >= 0.6 ? 'usual' : 'low' };
}

/** Of a thousand who saw the post, how many did this. Two digits: reposts are often fewer than one in ten thousand. */
export const perThousand = (n: number | null, views: number | null): number | null => (n === null || !views ? null : Math.round((n / views) * 100_000) / 100);

/* ---------- what the tab shows ---------- */

/** quiet: the account is fine, but nothing was posted for days. */
export type OwnState = 'new' | 'active' | 'quiet' | 'closed' | 'missing';

/** With no post for this long an account is called quiet. */
export const QUIET_HOURS = 72;

export const ownState = (stored: 'new' | 'active' | 'closed' | 'missing', lastPostAt: string | null, now: Date): OwnState =>
  stored === 'active' && (lastPostAt === null || now.getTime() - Date.parse(lastPostAt) > QUIET_HOURS * HOUR_MS) ? 'quiet' : stored;

export interface OwnAccount {
  id: number;
  handle: string;
  name: string | null;
  avatarUrl: string | null;
  niche: NicheMark | null;
  state: OwnState;
  /** Why the last reading failed. */
  trouble: string | null;
  addedAt: string;
  readAt: string | null;
  lastPostAt: string | null;
  followers: { now: number | null; day: number | null; week: number | null; month: number | null; spark: number[] };
  /** How many posts of its own came out, without reposts and answers. */
  posts: { week: number; month: number };
  usualViews: number | null;
  /** The posts of the last 30 days together, with what they gained over the last day. */
  totals: Record<Measure, Grown>;
  best: { postId: string; views: number } | null;
  /** What it posted since midnight in the report's time zone. */
  today: OwnDay;
  /** How many posts of its own came out the day before, midnight to midnight in the report's time zone; null when it was added only today. */
  yesterday: number | null;
}

export type AnalysisState = 'queued' | 'running' | 'done' | 'error';

export interface AccountPost {
  postId: string;
  url: string;
  text: string;
  postedAt: string;
  media: PostMedia | null;
  videoS: number | null;
  measuredAt: string | null;
  measures: Record<Measure, Grown>;
  tempoPerHour: number | null;
  spark: number[];
  times: number | null;
  verdict: PostVerdict;
  analysis: { state: AnalysisState; step: number; at: string; error: string | null } | null;
  /** Going faster than the account's posts usually do, right now. */
  rising: Rising | null;
  /** The panel's text it was made from. */
  from: PostOrigin | null;
}

export interface PostOrigin {
  candidateId: number;
  threadId: number;
  hero: string;
  /** Heroes of that thread not posted yet, and how many of them have a text. */
  left: number;
  written: number;
}

/** A post that is taking off, with whose it is. */
export interface RisingPost {
  accountId: number;
  handle: string;
  post: AccountPost;
}

export interface OwnAccountsResponse {
  accounts: OwnAccount[];
  /** The service the counts are read through is switched off in the settings. */
  readingOff: boolean;
  /** What the writer of new posts is told about the results of these accounts. */
  learned: Learned;
  /** When "today" began, and in which time zone. */
  day: { from: string; timeZone: string };
}

export interface OwnAccountResponse {
  account: OwnAccount;
  posts: AccountPost[];
  picture: Picture;
  /** What its posts gained by the hour and by the day. */
  growth: AccountGrowth;
}

/** "@name", "name" or a link to the profile. Null when it is none of them. */
export function parseHandle(input: string): string | null {
  const text = input.trim();
  const link = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:[/?#].*)?$/i.exec(text);
  const handle = link ? link[1]! : text.replace(/^@/, '');
  // Pages of X itself, not accounts.
  if (link && /^(home|search|explore|i|settings|messages|notifications)$/i.test(handle)) return null;
  return /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : null;
}

/** What a follower count gained over so many days; null until there is a reading that old. */
export function followerGain(readings: { at: string; n: number }[], days: number): number | null {
  const sorted = [...readings].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = sorted.at(-1);
  if (!last) return null;
  const base = sorted.filter((r) => Date.parse(r.at) <= Date.parse(last.at) - days * 24 * HOUR_MS + SLACK_MS).at(-1);
  return base ? last.n - base.n : null;
}

export const tempoOf = (readings: Reading[]): number | null => tempoPerHour(readings.flatMap((r) => (r.views === null ? [] : [{ at: r.at, views: r.views }])));
