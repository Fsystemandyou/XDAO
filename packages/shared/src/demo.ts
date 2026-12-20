/**
 * Demo data: invented people, invented posts. Used by the database seed and by
 * the panel's offline mode so both show the same thing. No real person appears here.
 */
import { buildCard, buildFreshCard, countCategories, sortByViews, type FeedRow } from './feed';
import type { CategoryInfo, FeedResponse, FreshResponse, NicheInfo, Snapshot } from './types';

export const DEMO_NICHE: NicheInfo = {
  slug: 'stories',
  name: 'Истории',
  minViews: 600_000,
  windowHours: 30,
};

export const DEMO_CATEGORIES: CategoryInfo[] = [
  { slug: 'divorce', name: 'разводы', tone: 'warm' },
  { slug: 'showbiz', name: 'шоу-бизнес', tone: 'cool' },
  { slug: 'sport', name: 'спорт', tone: 'cool' },
  { slug: 'addiction', name: 'смерть и зависимость', tone: 'cool' },
  { slug: 'true-crime', name: 'тру-крайм', tone: 'cool' },
  { slug: 'money-win', name: 'деньги: успех и богатство', tone: 'warm' },
  { slug: 'money-loss', name: 'деньги: потери и обман', tone: 'warm' },
  { slug: 'people', name: 'обычные люди', tone: 'cool' },
  { slug: 'police', name: 'полиция и задержания', tone: 'cool' },
  { slug: 'tech', name: 'ИИ и технологии', tone: 'cool' },
  { slug: 'politics', name: 'политика', tone: 'cool' },
  { slug: 'places', name: 'города и образ жизни', tone: 'cool' },
  { slug: 'other', name: 'другое', tone: 'cool' },
];

export interface DemoPost {
  id: string;
  author: string;
  hoursAgo: number;
  text: string;
  category: string;
  hero: { name: string; descriptor: string; birthYear: number | null; hasWiki: boolean } | null;
  /** Latest view count. */
  views: number;
  /** Views gained per hour over the last measurements. */
  tempo: number;
  involvesMinor?: boolean;
  /** Other niche posts about the same hero. */
  repeats?: number;
  /** Views of the best post published from a thread started here. */
  bestContinuation?: number;
}

export const DEMO_POSTS: DemoPost[] = [
  {
    id: '1990000000000000001',
    author: 'dailyverdict',
    hoursAgo: 27,
    text: 'Orrin Vale told his ex-wife to "keep the house and lose my number" in a leaked voicemail, then asked the court for half of her bakery chain.',
    category: 'divorce',
    hero: { name: 'Orrin Vale', descriptor: 'Американский актёр', birthYear: 1979, hasWiki: true },
    views: 2_610_000,
    tempo: 115_000,
    bestContinuation: 716_000,
  },
  {
    id: '1990000000000000002',
    author: 'setleaks',
    hoursAgo: 23,
    text: 'Sable Quint says she was paid $4 million for the sequel, $6 million less than her co-star, and found out from the catering crew.',
    category: 'showbiz',
    hero: { name: 'Sable Quint', descriptor: 'Американская актриса и продюсер (род. 1990)', birthYear: 1990, hasWiki: true },
    views: 2_040_000,
    tempo: 166_000,
    repeats: 3,
  },
  {
    id: '1990000000000000003',
    author: 'benchreport',
    hoursAgo: 21,
    text: 'Kasimir Dune walked away from a $90 million extension because the club would not let his brother sit on the bench.',
    category: 'sport',
    hero: { name: 'Kasimir Dune', descriptor: 'Баскетболист', birthYear: 1994, hasWiki: true },
    views: 1_870_000,
    tempo: 182_000,
  },
  {
    id: '1990000000000000004',
    author: 'ledgerwatch',
    hoursAgo: 16,
    text: 'Petra Wynn says her manager of 14 years moved $11 million into a shell company named after her dog.',
    category: 'money-loss',
    hero: { name: 'Petra Wynn', descriptor: 'Певица', birthYear: 1986, hasWiki: true },
    views: 1_420_000,
    tempo: 112_000,
  },
  {
    id: '1990000000000000005',
    author: 'afterthecredits',
    hoursAgo: 15,
    text: 'Odette Farrow explains why she checked herself into rehab the morning after winning the biggest award of her career.',
    category: 'addiction',
    hero: { name: 'Odette Farrow', descriptor: 'Британская актриса (род. 1975)', birthYear: 1975, hasWiki: true },
    views: 1_310_000,
    tempo: 74_000,
  },
  {
    id: '1990000000000000006',
    author: 'oddsandends',
    hoursAgo: 20,
    text: 'Lior Ashby bet $600,000 that he could sell out an arena with no opening act and no announcement. It took 41 minutes.',
    category: 'money-win',
    hero: { name: 'Lior Ashby', descriptor: 'Музыкант и предприниматель', birthYear: 1983, hasWiki: true },
    views: 1_190_000,
    tempo: 32_000,
    bestContinuation: 318_000,
  },
  {
    id: '1990000000000000007',
    author: 'coldfilesdaily',
    hoursAgo: 24,
    text: 'Bram Lockridge spent 9 years in prison for a robbery that happened while he was on live television in another state.',
    category: 'true-crime',
    hero: { name: 'Bram Lockridge', descriptor: 'Бывший телеведущий', birthYear: 1968, hasWiki: false },
    views: 970_000,
    tempo: 52_000,
    repeats: 1,
  },
  {
    id: '1990000000000000008',
    author: 'localfeed',
    hoursAgo: 9,
    text: 'A 16 year old filmed the moment a sinkhole opened under her school bus stop, and the clip is everywhere.',
    category: 'people',
    hero: null,
    views: 840_000,
    tempo: 96_000,
    involvesMinor: true,
  },
];

const HOUR_MS = 3_600_000;
const SERIES_POINTS = 8;

/**
 * Hourly measurements ending at `now`. The last three hours grow by exactly
 * `tempo` per hour, earlier hours a little slower, so the curve bends upward.
 */
export function demoSnapshots(post: DemoPost, now: Date): Snapshot[] {
  const points: Snapshot[] = [];
  for (let back = SERIES_POINTS - 1; back >= 0; back--) {
    const recent = Math.min(back, 3) * post.tempo;
    const older = Math.max(0, back - 3) * post.tempo * 0.6;
    points.push({
      at: new Date(now.getTime() - back * HOUR_MS).toISOString(),
      views: Math.max(0, Math.round(post.views - recent - older)),
    });
  }
  return points;
}

export function demoRow(post: DemoPost, index: number, now: Date): FeedRow {
  const category = DEMO_CATEGORIES.find((c) => c.slug === post.category) ?? null;
  return {
    postId: post.id,
    url: `https://x.com/${post.author}/status/${post.id}`,
    author: post.author,
    text: post.text,
    postedAt: new Date(now.getTime() - post.hoursAgo * HOUR_MS).toISOString(),
    media: null,
    retelling: null,
    involvesMinor: post.involvesMinor ?? false,
    labeled: true,
    hero: post.hero ? { id: index + 1, imageUrl: null, ...post.hero } : null,
    category,
    repeats: post.repeats ?? 0,
    continuations: post.bestContinuation ? 1 : 0,
    bestContinuationViews: post.bestContinuation ?? null,
    story: post.bestContinuation
      ? { threadId: 1, threadStatus: 'done', threadError: null, startedAt: null, plot: 'громкий поступок ради денег', shockType: 'наглость и крупные суммы', antagonist: 'бывшая жена', heroes: 5, writing: 1, written: 2, posted: 1 }
      : null,
  };
}

/** The "новые" tab in demo mode: the same posts, received an hour after they were posted. */
export function demoFresh(now: Date = new Date()): FreshResponse {
  const cards = DEMO_POSTS.map((post, i) => {
    const row = demoRow(post, i, now);
    return buildFreshCard(row, demoSnapshots(post, now), new Date(Date.parse(row.postedAt) + HOUR_MS / 2).toISOString(), DEMO_NICHE, now);
  }).sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
  return { niche: DEMO_NICHE, hours: 24, total: cards.length, empty: 0, cards };
}

/** The feed exactly as the API would return it, built from the demo posts. */
export function demoFeed(now: Date = new Date()): FeedResponse {
  const cards = DEMO_POSTS.map((post, i) => buildCard(demoRow(post, i, now), demoSnapshots(post, now), DEMO_NICHE.minViews)).filter(
    (card) => card !== null,
  );
  return {
    niche: DEMO_NICHE,
    span: 'today',
    threadMinutes: { low: 13, high: 40 },
    total: cards.length,
    stalled: null,
    todo: { ready: 1, toCheck: 0, noClip: 1, toWrite: 0 },
    readyThreads: DEMO_POSTS.filter((p) => p.bestContinuation).length,
    categories: countCategories(cards, DEMO_CATEGORIES),
    cards: sortByViews(cards),
  };
}
