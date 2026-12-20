/**
 * Which stored posts are about something like this one, by their words alone (TF-IDF and cosine). No model and no
 * vector index: a few thousand short texts are compared in a moment, and a model then picks among the nearest.
 */

const STOP = new Set(
  'a an the and or but if then than that this these those to of in on at by for from with without about into over after before as is are was were be been being has have had do does did will would can could should may might must not no nor so too very just only also its it he she they them his her their theirs him you your we our i me my who whom which what when where why how all any both each few more most other some such own same out up down off again once here there s t re ve ll d m says said say told asked one two new now via'.split(' '),
);

/** Words cut to a common beginning: "divorced", "divorcing" and "divorce" are one. */
export function terms(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/https?:\/\/\S+|@\w+/g, ' ')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .match(/\p{L}{3,}/gu) ?? []
  )
    .filter((w) => !STOP.has(w))
    .map((w) => (w.length > 5 ? w.replace(/(ingly|edly|ing|ed|es|s|ly|e)$/, '') : w.replace(/s$/, '')));
}

export interface Doc {
  id: string;
  text: string;
}

const counts = (words: string[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const w of words) map.set(w, (map.get(w) ?? 0) + 1);
  return map;
};

/** The nearest posts, nearest first. `score` is from 0 to 1. Near-copies of each other are given once. */
export function nearest(text: string, docs: Doc[], limit: number): { id: string; score: number }[] {
  const bags = docs.map((d) => counts(terms(d.text)));
  const inDocs = new Map<string, number>();
  for (const bag of bags) for (const w of bag.keys()) inDocs.set(w, (inDocs.get(w) ?? 0) + 1);
  const weight = (bag: Map<string, number>): Map<string, number> => new Map([...bag].map(([w, n]) => [w, (1 + Math.log(n)) * Math.log((docs.length + 1) / ((inDocs.get(w) ?? 0) + 0.5))]));
  const size = (v: Map<string, number>) => Math.sqrt([...v.values()].reduce((sum, x) => sum + x * x, 0)) || 1;
  const cosine = (a: Map<string, number>, b: Map<string, number>) => {
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    let dot = 0;
    for (const [w, x] of small) dot += x * (big.get(w) ?? 0);
    return dot / (size(a) * size(b));
  };

  const asked = weight(counts(terms(text)));
  const found = bags
    .map((bag, i) => ({ id: docs[i]!.id, vector: weight(bag), score: 0 }))
    .map((d) => ({ ...d, score: cosine(asked, d.vector) }))
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score);
  const out: typeof found = [];
  for (const d of found) {
    if (out.length >= limit) break;
    if (!out.some((o) => cosine(o.vector, d.vector) > 0.9)) out.push(d);
  }
  return out.map(({ id, score }) => ({ id, score: Math.round(score * 1000) / 1000 }));
}
