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

/** State of the latest thread started from a post. Plot fields are null until the analysis is done. */
export interface CardStory {
  threadStatus: ThreadStatus;
  threadError: string | null;
  plot: string | null;
  shockType: string | null;
  antagonist: string | null;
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
  /** The latest thread started from this post and what it found out about the plot. */
  story: CardStory | null;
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

export interface AccountTask {
  kind: 'read_source' | 'remeasure' | 'search';
  status: 'queued' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  postsFound: number | null;
  error: string | null;
  /** What was read: "@handle", "список 123", "поиск: …" or "перемер N постов". */
  target: string;
}

export interface AccountInfo {
  id: number;
  handle: string;
  status: AccountStatus;
  statusChangedAt: string;
  lastSeenAt: string | null;
  note: string | null;
  lastTask: AccountTask | null;
}

export interface SourceRow {
  id: number;
  kind: 'account' | 'list' | 'search';
  value: string;
  active: boolean;
  intervalMinutes: number;
  lastPlannedAt: string | null;
}

/** Everything the "Мои аккаунты" tab shows. */
export interface CollectOverview {
  accounts: AccountInfo[];
  sources: SourceRow[];
  queue: { queued: number; running: number; done24h: number; failed24h: number };
  postsLast24h: number;
}

/** One candidate hero of a thread with the filters' verdict. */
export interface ThreadCandidate {
  id: number;
  name: string;
  story: string;
  yearPublic: number | null;
  counterpart: string | null;
  round: number;
  period: string | null;
  status: 'found' | 'accepted' | 'rejected' | 'manual';
  rejectReason: string | null;
  fame: number | null;
  descriptor: string | null;
  birthYear: number | null;
  imageUrl: string | null;
  hasWiki: boolean;
  /** How many times the niche already posted about this hero. */
  nichePosts: number;
  sources: { url: string; title: string | null }[];
  /** pending = not looked for yet, found = clip below, none = nothing suitable, error = could not check. */
  clipState: 'pending' | 'found' | 'none' | 'error';
  clipNote: string | null;
  clip: {
    youtubeId: string;
    title: string | null;
    channel: string | null;
    startS: number;
    endS: number;
    speaker: 'hero' | 'counterpart';
    quote: string | null;
    /** The cut file: none = not made yet, ready = can be downloaded, error = could not be made (see note). */
    file: { clipId: number; state: 'none' | 'ready' | 'error'; note: string | null; bytes: number | null; durationS: number | null; width: number | null; height: number | null };
  } | null;
  /** Whether X already has posts about this story. */
  xCheck: {
    state: 'waiting' | 'clear' | 'found' | 'unsorted';
    checkedAt: string | null;
    /** Posts that mention the hero inside the repeat window, biggest first. */
    posts: { url: string; authorHandle: string; text: string; postedAt: string; views: number | null; sameStory: boolean | null }[];
  };
  /** Ready text of the post, or null while it is being written. */
  postText: string | null;
}

export interface ThreadDetail {
  id: number;
  status: ThreadStatus;
  mode: ThreadMode;
  round: number;
  error: string | null;
  sourcePostId: string | null;
  sourceUrl: string | null;
  startedAt: string | null;
  deadlineAt: string | null;
  finishedAt: string | null;
  plot: { plot: string; shockType: string | null; antagonist: string | null; heroRole: string | null; mustHave: string[] } | null;
  candidates: ThreadCandidate[];
}

/** A row of the threads list. */
export interface ThreadSummary {
  id: number;
  status: ThreadStatus;
  mode: ThreadMode;
  round: number;
  error: string | null;
  createdAt: string;
  deadlineAt: string | null;
  plot: string | null;
  heroName: string | null;
  sourceText: string | null;
  found: number;
  accepted: number;
}

/** Why the filters turned a candidate down, in the operator's words. */
export const REJECT_REASON_TEXT: Record<string, string> = {
  minor: 'в истории несовершеннолетний',
  no_sources: 'меньше двух источников',
  year_unknown: 'год истории не установлен, нужна ручная проверка',
  before_min_year: 'история старше допустимого года',
  recent_repeat: 'ниша недавно постила про этого героя',
  low_fame: 'герой недостаточно известен',
};

/** Everything the "Аналитика" tab shows. */
export interface Analytics {
  windowHours: number;
  minViews: number;
  /** Posts of the feed window by category. */
  categories: { name: string; posts: number; hits: number; hitViews: number }[];
  /** Heroes the niche posted about most in the last 30 days. */
  heroes: { name: string; posts: number; bestViews: number; fame: number | null }[];
  /** Threads of the last 30 days. */
  threads: { status: ThreadStatus; count: number }[];
  candidates: { accepted: number; rejected: number; manual: number; reasons: { reason: string; count: number }[] };
  clips: { found: number; none: number; error: number; pending: number };
  /** Model calls of the last 7 days. */
  llm: { provider: string; ok: number; quota: number; error: number }[];
  /** Collection by day, last 7 days, newest first. */
  days: { day: string; posts: number; measurements: number }[];
}
