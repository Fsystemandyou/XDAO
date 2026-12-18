import type { PostJob, Remark } from './writing';
import type { PostMedia } from './collect';
import type { ClipStyle } from './clipstyle';
import type { Gain } from './tempo';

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
  threadId: number;
  threadStatus: ThreadStatus;
  threadError: string | null;
  plot: string | null;
  shockType: string | null;
  antagonist: string | null;
  /** Accepted heroes of the thread, and how far their posts are. */
  heroes: number;
  writing: number;
  written: number;
  posted: number;
}

/** One card of the "Продолжить нить" feed. */
export interface FeedCard {
  postId: string;
  url: string;
  author: string;
  text: string;
  /** What the post tells, in Russian; null until it is written. */
  retelling: string | null;
  postedAt: string;
  /** The post's picture or the still of its video; null when it has none or was not read yet. */
  media: PostMedia | null;
  views: number;
  /** When these views were read; null for a post that was never measured. */
  measuredAt: string | null;
  /** When the post was first seen above the niche's threshold. */
  hitAt: string | null;
  /** Views gained per hour, null until there are two measurements. */
  tempoPerHour: number | null;
  /** Views gained over the last day of measurements; null until there are two. */
  gain: Gain | null;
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

/** Why a received post is or is not among the hits. */
export type FreshState = 'hit' | 'low' | 'old' | 'unmeasured';

/** A post as it came in, whatever its views. */
export interface FreshCard extends Omit<FeedCard, 'views'> {
  /** Null when the post came without a view count. */
  views: number | null;
  receivedAt: string;
  state: FreshState;
}

/** Posts received lately, the last received first. */
export interface FreshResponse {
  niche: NicheInfo;
  hours: number;
  total: number;
  cards: FreshCard[];
}

/** What waits for the operator beyond the feed itself. */
export interface TodoCounts {
  /** Written, with a clip file, the facts checked without a remark, not posted and not put away. */
  ready: number;
  /** The same, but the facts are not checked or the check left remarks. */
  toCheck: number;
  /** Written, but without a clip. */
  noClip: number;
  /** Heroes with a clip and no text yet. */
  toWrite: number;
}

export interface FeedResponse {
  niche: NicheInfo;
  total: number;
  readyThreads: number;
  /** Why no new posts come in, in words for the operator; null while the agents work. */
  stalled: string | null;
  todo: TodoCounts;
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

export type AccountStatus = 'active' | 'paused' | 'logged_out' | 'limited' | 'suspended';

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

/** Everything the "Сбор" tab shows. */
export interface CollectOverview {
  accounts: AccountInfo[];
  sources: SourceRow[];
  queue: { queued: number; running: number; done24h: number; failed24h: number };
  postsLast24h: number;
  intake: {
    /** The last files of the outside collector, newest first. */
    files: IntakeFile[];
    /** New posts of the last two days, and how many of them were already too old to become a hit. */
    fresh48h: number;
    old48h: number;
  };
  state: {
    /** Null: the server could not find out. */
    dispatcher: boolean | null;
    /** The newest copy of the database on this machine. */
    backupAt: string | null;
    /** The newest copy sent to the private repository; null when that is switched off or nothing was sent yet. */
    offsiteAt: string | null;
    offsiteOn: boolean;
    /** Clips found but not downloaded yet: YouTube turned the server away or a tool failed. */
    clipsWaiting: number;
    /** When a model last answered, and how many calls have failed since. */
    ai: { answeredAt: string | null; failedSince: number };
  };
}

export interface IntakeFile {
  receivedAt: string;
  broken: string | null;
  posts: number;
  created: number | null;
  measured: number | null;
  skipped: number;
  noPicture: number;
  textCut: number;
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
  /** The thread is still going to look for a clip by itself. */
  clipWaiting: boolean;
  clipNote: string | null;
  clip: {
    youtubeId: string;
    title: string | null;
    channel: string | null;
    startS: number;
    endS: number;
    /** unknown = the clip was chosen by what is seen, who speaks in it was not asked. */
    speaker: 'hero' | 'counterpart' | 'unknown';
    quote: string | null;
    /** true = the event itself is in the frame, false = it is only talked about, null = the frames were not looked at. */
    showsAction: boolean | null;
    /** What is seen in the frames, one sentence. */
    seenNote: string | null;
    /** The cut file: none = not made yet, ready = can be downloaded, error = could not be made (see note). */
    file: {
      clipId: number;
      state: 'none' | 'ready' | 'error';
      note: string | null;
      /** With 'error': the panel will try again by itself. */
      retrying: boolean;
      bytes: number | null;
      durationS: number | null;
      width: number | null;
      height: number | null;
      /** How the file is dressed; null = the clean cut. */
      style: ClipStyle | null;
      /** Size of the clean cut: what an upright frame is taken from. */
      cleanWidth: number | null;
      cleanHeight: number | null;
    };
  } | null;
  /** Whether X already has posts about this story. */
  xCheck: {
    state: 'waiting' | 'clear' | 'found' | 'unsorted';
    checkedAt: string | null;
    /** Posts that mention the hero inside the repeat window, biggest first. */
    posts: { url: string; authorHandle: string; text: string; postedAt: string; views: number | null; sameStory: boolean | null }[];
  };
  /** Text of the post, or null when nobody asked to write it yet. */
  postText: string | null;
  /** What the fact check found in the text. An empty phrase is a remark about the whole text. */
  remarks: Remark[];
  /** Facts with links were collected for the post, see /api/candidates/:id/facts. */
  hasFacts: boolean;
  /** The text as it stands was compared with the collected facts. False after a change by hand. */
  checked: boolean;
  /** There is an earlier text to go back to. */
  canUndo: boolean;
  /** What is being done with the post now, or how the last attempt failed. */
  job: PostJob | null;
  /** How big the person is: best video on YouTube, best post on X in 21 days, Wikipedia readers a day. */
  figures: { youtubeMax: number | null; xBest21d: number | null; wikiPerDay: number | null };
  /** The niche's posts about the hero in the last 30 days, biggest first. */
  monthPosts: { url: string; author: string; views: number | null }[];
  /** The same person among the heroes of other threads: the work may be done already. Newest first. */
  elsewhere: { id: number; threadId: number; clip: boolean; text: boolean; posted: boolean }[];
  /** When the team marked the post as published on X; null for a draft. */
  postedAt: string | null;
}

/** A card of the "Посты" section: a hero whose text or clip is ready, with the thread it came from. */
export interface PostDraft {
  /** Put away by the operator. */
  hidden: boolean;
  threadId: number;
  plot: string | null;
  createdAt: string;
  /** The post its thread was started from, as it does now. */
  topic: PostTopic | null;
  /** The published post, when the team gave its link. No views until it is read for the first time. */
  own: OwnPost | null;
  hero: ThreadCandidate;
}

export interface PostTopic {
  url: string;
  author: string;
  views: number;
  tempoPerHour: number | null;
  gain: Gain | null;
  measuredAt: string;
}

export interface OwnPost {
  url: string;
  author: string;
  views: number | null;
  tempoPerHour: number | null;
  gain: Gain | null;
  measuredAt: string | null;
}

export interface PostsResponse {
  posts: PostDraft[];
  /** Heroes of finished searches who have a clip and no text yet, the best known first. */
  toWrite: PostDraft[];
  /** The niche's threshold, the measure of whether a topic still grows. */
  minViews: number;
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
  /** What each round looked for, in order: the exact plot or a wider version. Empty for old threads. */
  searched: string[];
  /** What its questions to Claude would cost at API prices. Null for threads from before this was written down. */
  spentUsd: number | null;
  /** YouTube turned this server away: no clips are looked for until then. */
  youtubeRestUntil: string | null;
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
  minor: 'права или безопасность несовершеннолетнего',
  no_sources: 'меньше двух источников',
  year_unknown: 'год истории не установлен, нужна ручная проверка',
  before_min_year: 'история старше допустимого года',
  recent_repeat: 'ниша недавно постила про этого героя',
  low_fame: 'герой недостаточно известен',
  facts_unknown: 'Wikidata не ответила: возраст и известность не проверены',
};

/** Everything the "Аналитика" tab shows. */
export interface Analytics {
  windowHours: number;
  minViews: number;
  /** Posts of the feed window by category. */
  categories: { name: string; posts: number; hits: number; hitViews: number }[];
  /** Who brings the hits, over 30 days. Only posts whose views are known are counted. */
  authors: { handle: string; posts: number; hits: number; bestViews: number }[];
  /** The last files of the outside collector, newest first. */
  files: IntakeFile[];
  /** What the team has published and given the link of, the latest first. */
  own: { name: string; plot: string | null; postedAt: string; url: string; views: number | null }[];
  /** Heroes the niche posted about most in the last 30 days. */
  heroes: { name: string; posts: number; /** Null: the views of these posts were never measured. */ bestViews: number | null; fame: number | null }[];
  /** Threads of the last 30 days. */
  threads: { status: ThreadStatus; count: number }[];
  candidates: { accepted: number; rejected: number; manual: number; reasons: { reason: string; count: number }[] };
  clips: { found: number; none: number; error: number; pending: number };
  /** Model calls of the last 7 days. */
  llm: { provider: string; ok: number; quota: number; error: number }[];
  /** What the calls of the last 7 days took, dearest first. At API prices; calls without a price are not counted. */
  spend: { todayUsd: number; weekUsd: number; since: string | null; purposes: { name: string; calls: number; tokens: number; costUsd: number }[] };
  /** Collection by day, last 7 days, newest first. */
  days: { day: string; posts: number; measurements: number }[];
}
