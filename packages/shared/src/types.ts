/** Colour group of a category chip: "warm" is used for money and divorce topics. */
export type CategoryTone = 'warm' | 'cool';

export interface Snapshot {
  /** ISO timestamp of the measurement. */
  at: string;
  views: number;
}

export interface HeroInfo {
  id: number;
  name: string;
  descriptor: string | null;
  birthYear: number | null;
  hasWiki: boolean;
  imageUrl: string | null;
}

export interface CategoryInfo {
  slug: string;
  name: string;
  tone: CategoryTone;
}

export interface CategoryCount extends CategoryInfo {
  count: number;
}

/** One card of the "Продолжить нить" feed. */
export interface FeedCard {
  postId: string;
  url: string;
  author: string;
  text: string;
  postedAt: string;
  views: number;
  /** Views gained per hour, null until there are two measurements. */
  tempoPerHour: number | null;
  /** View counts over time, oldest first. Drawn as a sparkline. */
  spark: number[];
  hero: HeroInfo | null;
  category: CategoryInfo | null;
  /** How many other posts in the niche are about the same hero. */
  repeats: number;
  /** How many threads were started from this post. */
  continuations: number;
  /** Views of the best post published from those threads. */
  bestContinuationViews: number | null;
  /** False when a thread must not be started from this post. */
  canContinue: boolean;
  blockedReason: string | null;
}

export interface NicheInfo {
  slug: string;
  name: string;
  minViews: number;
  windowHours: number;
}

export interface FeedResponse {
  niche: NicheInfo;
  total: number;
  readyThreads: number;
  categories: CategoryCount[];
  cards: FeedCard[];
}

export type ThreadMode = 'similar_plot' | 'same_hero';

export type ThreadStatus =
  | 'queued'
  | 'analyzing'
  | 'searching'
  | 'filtering'
  | 'clipping'
  | 'done'
  | 'partial'
  | 'failed';

export interface CreateThreadRequest {
  niche: string;
  mode: ThreadMode;
  /** Start from a post that is already in the feed. */
  postId?: string;
  /** Or start from pasted post links, one thread per link. */
  urls?: string[];
}

export interface CreateThreadResponse {
  threads: { id: number; sourcePostId: string | null; sourceUrl: string | null; status: ThreadStatus }[];
  rejected: { input: string; reason: string }[];
}

export type AccountStatus = 'active' | 'paused' | 'logged_out' | 'limited';

export interface AccountInfo {
  id: number;
  handle: string;
  status: AccountStatus;
  lastSeenAt: string | null;
  note: string | null;
}
