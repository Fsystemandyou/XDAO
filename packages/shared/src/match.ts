/**
 * Which of the panel's texts a published post was made from. The operator changes a word or cuts a paragraph before
 * posting, so the texts are compared by their runs of three words, not letter by letter.
 */

export interface PublishedPost {
  postId: string;
  text: string;
  postedAt: string;
}

export interface WrittenText {
  id: number;
  /** The present text and the one before it: the post may have been written anew after it went out. */
  texts: string[];
  createdAt: string;
  /** Posts the operator has said are not this one. */
  not: string[];
}

/** Shorter than this a text says too little to be recognised by. */
const NEEDS_RUNS = 12;
/** Two posts about one event share names and quotes, hardly half of everything. */
const SAME_FROM = 0.5;

function runsOf(text: string): Set<string> {
  const words =
    text
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const runs = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i++) runs.add(words.slice(i, i + 3).join(' '));
  return runs;
}

function shared(a: Set<string>, b: Set<string>): number {
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  if (small.size < NEEDS_RUNS) return 0;
  let same = 0;
  for (const run of small) if (big.has(run)) same++;
  return same / small.size;
}

/** How much of the shorter text stands in the longer one, 0 to 1. */
export const textShare = (a: string, b: string): number => shared(runsOf(a), runsOf(b));

/** Each text gets at most one post, the first that went out with it, and each post at most one text. */
export function matchPublished(posts: PublishedPost[], written: WrittenText[]): { postId: string; id: number; share: number }[] {
  const drafts = written.map((w) => ({ ...w, runs: w.texts.filter(Boolean).map(runsOf) }));
  const taken = new Set<number>();
  const found: { postId: string; id: number; share: number }[] = [];
  for (const post of [...posts].sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt))) {
    const runs = runsOf(post.text);
    let best: { id: number; share: number } | null = null;
    for (const d of drafts) {
      if (taken.has(d.id) || d.not.includes(post.postId) || Date.parse(d.createdAt) > Date.parse(post.postedAt)) continue;
      const share = Math.max(0, ...d.runs.map((r) => shared(runs, r)));
      if (share >= SAME_FROM && share > (best?.share ?? 0)) best = { id: d.id, share };
    }
    if (!best) continue;
    taken.add(best.id);
    found.push({ postId: post.postId, id: best.id, share: Math.round(best.share * 100) / 100 });
  }
  return found;
}
