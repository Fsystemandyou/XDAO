/** "This is on X already": what a card is covered with, so that nobody posts the same story twice. */
import type { ThreadCandidate } from './types';

export interface AlreadyPosted {
  /** 'this' = the text itself is out, 'own' = our account has posted the story, 'hero' = it has posted something about the hero, 'thread' = every hero found for the plot is out, 'other' = somebody else has. */
  by: 'this' | 'own' | 'hero' | 'thread' | 'other';
  at: string | null;
  url: string | null;
  author: string | null;
  views: number | null;
  /** Posts that tell the story, this one included. */
  count: number;
}

/** A hero of a thread: is his story out? Only posts judged to tell this very story count: the same person in another story covers nothing. */
export function alreadyPosted(c: Pick<ThreadCandidate, 'postedAt' | 'xCheck'>): AlreadyPosted | null {
  if (c.postedAt !== null) return { by: 'this', at: c.postedAt, url: null, author: null, views: null, count: 1 };
  const same = c.xCheck.posts.filter((p) => p.sameStory === true);
  const ours = same.find((p) => p.own);
  if (ours) return { by: 'own', at: ours.postedAt, url: ours.url, author: ours.authorHandle, views: ours.views, count: same.length };
  const best = [...same].sort((a, b) => (b.views ?? -1) - (a.views ?? -1))[0];
  return best ? { by: 'other', at: best.postedAt, url: best.url, author: best.authorHandle, views: best.views, count: same.length } : null;
}
