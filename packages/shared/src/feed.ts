import { gainOver, tempoPerHour } from './tempo';
import type { PostMedia } from './collect';
import type { AlreadyPosted } from './alreadyposted';
import type { NicheMark } from './accountniche';
import type { CardStory, CategoryCount, CategoryInfo, FeedCard, FreshCard, FreshState, HeroInfo, NicheInfo, Snapshot } from './types';

/** A post as stored, before view measurements are attached. */
export interface FeedRow {
  postId: string;
  url: string;
  author: string;
  text: string;
  retelling: string | null;
  postedAt: string;
  media: PostMedia | null;
  involvesMinor: boolean;
  /** False until a model has labelled the post (hero, category, minor flag). */
  labeled: boolean;
  hero: HeroInfo | null;
  category: CategoryInfo | null;
  authorNiche?: NicheMark | null;
  posted?: AlreadyPosted | null;
  repeats: number;
  continuations: number;
  bestContinuationViews: number | null;
  story: CardStory | null;
  /** The middle view count of the author's posts of the last month, see USUAL_MIN_POSTS. */
  usualViews?: number | null;
}

/** With fewer posts of an author than this nobody knows what is usual for him. */
export const USUAL_MIN_POSTS = 8;

/** "3.4" = 3.4 times the author's usual views. Null below twice: every second post is above the middle one. */
export function timesUsual(views: number | null, usual: number | null | undefined): number | null {
  if (views === null || !usual || usual <= 0 || views < usual * 2) return null;
  const times = views / usual;
  return times < 10 ? Math.round(times * 10) / 10 : Math.round(times);
}

export const MINOR_BLOCK_REASON = 'История затрагивает права или безопасность несовершеннолетнего. Нить по такому посту не запускается.';
export const UNLABELED_BLOCK_REASON = 'Пост ещё не размечен. Нить можно запустить после разметки.';

/** Why a thread may not start from this post, or null if it may. Unlabelled posts are blocked: the minor check has not run yet. */
export function blockReason(post: { labeled: boolean; involvesMinor: boolean }): string | null {
  if (post.involvesMinor) return MINOR_BLOCK_REASON;
  if (!post.labeled) return UNLABELED_BLOCK_REASON;
  return null;
}

const SPARK_POINTS = 12;

type Niche = Pick<NicheInfo, 'minViews' | 'windowHours'>;

/** The same rule as the feed's query: young enough first, then enough views. */
export function freshState(post: { views: number | null; postedAt: string }, niche: Niche, now: Date): FreshState {
  if (Date.parse(post.postedAt) < now.getTime() - niche.windowHours * 3_600_000) return 'old';
  if (post.views === null) return 'unmeasured';
  return post.views >= niche.minViews ? 'hit' : 'low';
}

/** Turns a stored post and its view measurements into a feed card. Null if the post was never measured. */
export function buildCard(row: FeedRow, snapshots: Snapshot[], minViews = Infinity): FeedCard | null {
  const { views, ...card } = anyCard(row, snapshots, minViews);
  return views === null ? null : { ...card, views };
}

/** A card for a post that has just come in: it is shown whatever its views, even with none. */
export function buildFreshCard(row: FeedRow, snapshots: Snapshot[], receivedAt: string, niche: Niche, now: Date): FreshCard {
  const card = anyCard(row, snapshots, niche.minViews);
  return { ...card, receivedAt, state: freshState(card, niche, now) };
}

function anyCard(row: FeedRow, snapshots: Snapshot[], minViews: number): Omit<FreshCard, 'receivedAt' | 'state'> {
  const sorted = [...snapshots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = sorted[sorted.length - 1];

  return {
    postId: row.postId,
    url: row.url,
    author: row.author,
    text: row.text,
    retelling: row.retelling,
    postedAt: row.postedAt,
    media: row.media,
    views: last?.views ?? null,
    measuredAt: last?.at ?? null,
    hitAt: sorted.find((s) => s.views >= minViews)?.at ?? null,
    tempoPerHour: tempoPerHour(sorted),
    gain: gainOver(sorted),
    spark: sorted.slice(-SPARK_POINTS).map((s) => s.views),
    timesUsual: timesUsual(last?.views ?? null, row.usualViews),
    hero: row.hero,
    category: row.category,
    authorNiche: row.authorNiche ?? null,
    posted: row.posted ?? null,
    repeats: row.repeats,
    continuations: row.continuations,
    bestContinuationViews: row.bestContinuationViews,
    story: row.story,
    canContinue: blockReason(row) === null,
    blockedReason: blockReason(row),
  };
}

/** Cards per category, in the order the categories are configured. Empty categories are kept. */
export function countCategories(cards: FeedCard[], categories: CategoryInfo[]): CategoryCount[] {
  const counts = new Map<string, number>();
  for (const card of cards) {
    if (card.category) counts.set(card.category.slug, (counts.get(card.category.slug) ?? 0) + 1);
  }
  return categories.map((c) => ({ ...c, count: counts.get(c.slug) ?? 0 }));
}

export function sortByViews(cards: FeedCard[]): FeedCard[] {
  return [...cards].sort((a, b) => b.views - a.views);
}

/** Views older than this say little about a post that is still growing. */
export const STALE_HOURS = 6;

export const isStale = (measuredAt: string | null, now: Date): boolean =>
  measuredAt !== null && now.getTime() - Date.parse(measuredAt) >= STALE_HOURS * 3_600_000;

/** How far ahead "soon a hit" looks. */
const SOON_HOURS = 12;

/**
 * In how many hours the post reaches the threshold if it keeps its pace, or null when that is not
 * soon, not inside the window, or not to be told: the count is old. A post measured once is judged
 * by its average since it was posted.
 */
export function hoursToHit(
  post: { views: number | null; tempoPerHour: number | null; measuredAt: string | null; postedAt: string },
  niche: Niche,
  now: Date,
): number | null {
  const { views, measuredAt } = post;
  if (views === null || measuredAt === null || views >= niche.minViews || isStale(measuredAt, now)) return null;
  const ageH = (Date.parse(measuredAt) - Date.parse(post.postedAt)) / 3_600_000;
  // In the first minutes a handful of views makes any average meaningless.
  const pace = post.tempoPerHour ?? (ageH >= 0.5 ? views / ageH : 0);
  if (pace <= 0) return null;
  // Counted from the measurement; told from now. A count five hours old with five hours to go is "any moment", not "in five hours".
  const sinceH = Math.max(0, (now.getTime() - Date.parse(measuredAt)) / 3_600_000);
  const hours = (niche.minViews - views) / pace;
  if (hours <= SOON_HOURS && ageH + hours <= niche.windowHours) return Math.max(1, Math.round(hours - sinceH));
  return null;
}

export type FeedOrder = 'views' | 'tempo' | 'new';

/** A pace that was measured long ago says nothing about now, so such posts come last in the order of pace. */
export function orderCards<T extends Pick<FeedCard, 'tempoPerHour' | 'postedAt' | 'measuredAt'> & { views: number | null }>(cards: T[], order: FeedOrder, now: Date = new Date()): T[] {
  const by: Record<FeedOrder, (c: T) => number> = {
    views: (c) => c.views ?? -1,
    tempo: (c) => (c.tempoPerHour === null || isStale(c.measuredAt, now) ? -1 : c.tempoPerHour),
    new: (c) => Date.parse(c.postedAt),
  };
  return [...cards].sort((a, b) => by[order](b) - by[order](a));
}

/** Every word of the request is in the hero's name, the author or what the post says. */
export function matchesQuery(card: Pick<FeedCard, 'hero' | 'author' | 'text' | 'retelling'>, query: string): boolean {
  const text = `${card.hero?.name ?? ''} @${card.author} ${card.text} ${card.retelling ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

/** Posts about one hero go into one card: the first of them in the given order leads, the rest follow it. */
export function groupByHero<T extends Pick<FeedCard, 'hero'>>(cards: T[]): { card: T; more: T[] }[] {
  const groups: { card: T; more: T[] }[] = [];
  const of = new Map<number, { card: T; more: T[] }>();
  for (const card of cards) {
    const known = card.hero ? of.get(card.hero.id) : undefined;
    if (known) {
      known.more.push(card);
      continue;
    }
    const group = { card, more: [] };
    groups.push(group);
    if (card.hero) of.set(card.hero.id, group);
  }
  return groups;
}
