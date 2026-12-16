import { tempoPerHour } from './tempo';
import type { PostMedia } from './collect';
import type { CardStory, CategoryCount, CategoryInfo, FeedCard, HeroInfo, Snapshot } from './types';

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
  repeats: number;
  continuations: number;
  bestContinuationViews: number | null;
  story: CardStory | null;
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

/** Turns a stored post and its view measurements into a feed card. Null if the post was never measured. */
export function buildCard(row: FeedRow, snapshots: Snapshot[]): FeedCard | null {
  const sorted = [...snapshots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = sorted[sorted.length - 1];
  if (!last) return null;

  return {
    postId: row.postId,
    url: row.url,
    author: row.author,
    text: row.text,
    retelling: row.retelling,
    postedAt: row.postedAt,
    media: row.media,
    views: last.views,
    tempoPerHour: tempoPerHour(sorted),
    spark: sorted.slice(-SPARK_POINTS).map((s) => s.views),
    hero: row.hero,
    category: row.category,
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
