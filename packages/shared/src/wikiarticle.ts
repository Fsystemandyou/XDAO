/** What a Wikipedia article says about one story, and the newspapers it cites for it. */
import { decodeEntities } from './webpage';

export interface ArticlePart {
  text: string;
  /** Links cited beside the sentences about the story, the closest first. */
  links: string[];
}

const plain = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();

function citedLinks(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [, id, body] of html.matchAll(/<li id="cite_note-([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)) {
    const links = [...body!.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"/g)].map((m) => decodeEntities(m[1]!)).filter((l) => !/(^|\.)(wikipedia\.org|archive\.(org|today|is|ph)|doi\.org|worldcat\.org|google\.[a-z.]+)$/.test(new URL(l).hostname));
    if (links.length > 0) out.set(id!, links);
  }
  return out;
}

/**
 * `keys` are the words of the story without the person's own name. Empty text: the article says nothing of it.
 * The opening is always given too: it tells who the person is.
 */
export function articlePart(page: string, keys: string[], max: number): ArticlePart {
  // The wiki writes the underscore of its own marks as an entity in some places and plainly in others.
  const html = page.replace(/cite&#95;/g, 'cite_');
  // "admits" has to find "admitted", so the ends of ordinary words are left off.
  const wanted = [...new Set(keys.map((k) => (/^[a-z]{6,}$/.test(k) ? k.slice(0, Math.max(5, k.length - 3)) : k.toLowerCase())))];
  const score = (text: string) => wanted.filter((k) => ` ${text.toLowerCase()}`.includes(` ${k}`)).length;
  const cited = citedLinks(html);

  const paragraphs = [...html.replace(/<(table|style|script)\b[\s\S]*?<\/\1>/gi, ' ').matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(([, inner], i) => {
      const text = plain(inner!);
      return { i, text, inner: inner!, score: score(text) };
    })
    .filter((p) => p.text.length > 40);
  const opening = paragraphs[0];
  const about = paragraphs.filter((p) => p.score >= 2).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 5);
  if (!opening || about.length === 0) return { text: '', links: [] };

  const ranked: { links: string[]; score: number }[] = [];
  for (const p of about) {
    // Citations stand after the sentence they belong to.
    for (const piece of p.inner.split(/(?<=<\/sup>)(?!\s*<sup)/)) {
      const ids = [...piece.matchAll(/href="#cite_note-([^"]+)"/g)].map((m) => m[1]!);
      if (ids.length > 0) ranked.push({ links: ids.flatMap((id) => cited.get(decodeEntities(id)) ?? cited.get(id) ?? []), score: score(plain(piece)) });
    }
  }
  const links = [...new Set(ranked.sort((a, b) => b.score - a.score).flatMap((r) => r.links))];

  let text = opening.text.slice(0, 500);
  for (const p of about.filter((x) => x.i !== opening.i)) if (text.length + p.text.length < max) text += `\n${p.text}`;
  return { text, links };
}
