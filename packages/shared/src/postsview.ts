/**
 * The filters of the "Посты" section: the topic of the hit a thread was started from, the thread itself, and the order.
 * Views, pace and growth are read from the numbers the panel shows on the card (see Posts.tsx), so the order by them
 * takes a function that gives the number.
 */
import { NO_TOPIC, type FreshTopic } from './freshview';
import type { PostDraft } from './types';

export const POSTS_ORDER = ['work', 'new', 'views', 'tempo', 'gain'] as const;
export type PostsOrder = (typeof POSTS_ORDER)[number];

/** The topics of the posts, the most frequent first; posts without one at the end. */
export function postsTopics(posts: PostDraft[]): FreshTopic[] {
  const byTopic = new Map<string, FreshTopic>();
  for (const p of posts) {
    const slug = p.category?.slug ?? NO_TOPIC;
    const known = byTopic.get(slug) ?? { slug, name: p.category?.name ?? 'без темы', tone: p.category?.tone ?? null, count: 0 };
    known.count += 1;
    byTopic.set(slug, known);
  }
  return [...byTopic.values()].sort((a, b) => Number(a.slug === NO_TOPIC) - Number(b.slug === NO_TOPIC) || b.count - a.count || a.name.localeCompare(b.name));
}

export interface PostsThread {
  id: number;
  count: number;
}

/** The threads the posts come from: the fullest first, then the newest. */
export function postsThreads(posts: PostDraft[]): PostsThread[] {
  const count = new Map<number, number>();
  for (const p of posts) count.set(p.threadId, (count.get(p.threadId) ?? 0) + 1);
  return [...count].map(([id, n]) => ({ id, count: n })).sort((a, b) => b.count - a.count || b.id - a.id);
}

export interface PostsFilter {
  topic: string | null;
  thread: number | null;
}

export const postsOf = (p: PostDraft, f: PostsFilter) => (f.topic === null || (p.category?.slug ?? NO_TOPIC) === f.topic) && (f.thread === null || p.threadId === f.thread);

/**
 * "work" keeps the order the list came in (each list has its own: what to publish first, what to write first).
 * The rest put the largest first; a post without the number goes to the end, and equal ones keep their places.
 */
export function postsOrdered(posts: PostDraft[], order: PostsOrder, number: (p: PostDraft, by: 'views' | 'tempo' | 'gain') => number | null): PostDraft[] {
  if (order === 'work') return posts;
  const key = (p: PostDraft) => (order === 'new' ? Date.parse(p.createdAt) : number(p, order));
  return posts
    .map((p, at) => ({ p, at, k: key(p) }))
    .sort((a, b) => (a.k === null) !== (b.k === null) ? (a.k === null ? 1 : -1) : (b.k ?? 0) - (a.k ?? 0) || a.at - b.at)
    .map((x) => x.p);
}
