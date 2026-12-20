/**
 * Facts for a post from pages that were already found and read: the model only writes them out.
 * Cheaper than sending a model to the web, and what it writes can be held against the pages by code.
 */
import { codeNumbers, factRules, placesPrompt, plainLetters, subjectLines, type Dossier, type WriteSubject } from './writing';

export interface SourcePage {
  url: string;
  title: string;
  date: string;
  text: string;
}

/** Names and numbers of the story. Its note is in Russian, the names in it are in Latin letters. */
export function storyKeys(s: WriteSubject): string[] {
  const found = `${s.heroName} ${s.counterpart ?? ''} ${s.story}`.match(/[A-Za-zÀ-ž][A-Za-zÀ-ž'’.-]*[A-Za-zÀ-ž]|\b\d{2,4}\b/g) ?? [];
  const seen = new Set<string>();
  return found.filter((w) => w.length > 2 && !/^(the|and|for|with|from|this|that)$/i.test(w) && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()));
}

/** At most two searches: the title of a known source says the story best, the names say the rest. */
export function factQueries(s: WriteSubject, titles: (string | null)[]): string[] {
  const name = s.heroName.trim();
  const short = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 140);
  const title = titles.find((t) => t && /[a-z]{4}/i.test(t) && t.trim().split(/\s+/).length >= 4);
  const keys = storyKeys(s).filter((k) => !name.toLowerCase().includes(k.toLowerCase()));
  const out = [
    title ? short(title.toLowerCase().includes(name.split(/\s+/).pop()!.toLowerCase()) ? title : `${name} ${title}`) : '',
    short([name, ...keys.slice(0, 7)].join(' ')),
  ];
  return [...new Set(out.filter(Boolean))];
}

/** A long page is cut to the paragraphs that speak of the story, in their own order; its opening always stays. */
export function passages(text: string, keys: string[], max: number): string {
  if (text.length <= max) return text;
  const parts = text.split('\n');
  const wanted = keys.map((k) => k.toLowerCase());
  const ranked = parts
    .map((p, i) => ({ i, p, score: i < 2 ? 1000 : wanted.filter((k) => p.toLowerCase().includes(k)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const kept: typeof ranked = [];
  let size = 0;
  for (const part of ranked) {
    if (size + part.p.length + 1 > max) continue;
    kept.push(part);
    size += part.p.length + 1;
  }
  return kept.length > 0 ? kept.sort((a, b) => a.i - b.i).map((k) => k.p).join('\n') : text.slice(0, max);
}

/** Fewer than this is too little to write from: the model then looks for itself. */
export const enoughPages = (pages: SourcePage[]) =>
  new Set(pages.map((p) => new URL(p.url).hostname.replace(/^www\./, ''))).size >= 3 && pages.reduce((n, p) => n + p.text.length, 0) >= 5000;

/** The model is given short addresses: it copies them without mistakes, and a link of its own making leads nowhere. */
export const pageAddress = (index: number) => `https://page/${index + 1}`;

export function buildPagesPrompt(subject: WriteSubject, pages: SourcePage[]): string {
  const safe = (s: string) => s.replace(/<\/?page\b[^>]*>/gi, ' ');
  return `You collect facts for a writer from the pages below. They were found by a search: some may be about another story or another person, leave those out.

${subjectLines(subject)}

${pages.map((p, i) => `<page url="${pageAddress(i)}" site="${new URL(p.url).hostname}"${p.date ? ` published="${p.date}"` : ''}>\n${safe(p.title)}\n${safe(p.text)}\n</page>`).join('\n\n')}

${placesPrompt(subject.sample)}${factRules('with the url of the page it stands on, copied from its tag')}`;
}

/** Numbers that are often spelled out on the page: "11" may stand there as "eleven". */
const SPELLED_UP_TO = 20;

/**
 * Keeps only what stands on the pages: known addresses, exact quotes, numbers that are there.
 * The short addresses become the real links here.
 */
export function heldAgainstPages(dossier: Dossier, pages: SourcePage[]): Dossier {
  const at = new Map(pages.map((p, i) => [pageAddress(i), ` ${plainLetters(p.text)} `]));
  const real = new Map(pages.map((p, i) => [pageAddress(i), p.url]));
  const numbers = new Set(pages.flatMap((p) => codeNumbers(`${p.date} ${p.title} ${p.text}`)).flatMap((n) => [n, n.replace(/^0+(?=\d)/, '')]));
  const facts = dossier.facts
    .filter((f) => at.has(f.url) && codeNumbers(f.text).every((n) => numbers.has(n) || Number(n) <= SPELLED_UP_TO))
    .map((f) => ({ ...f, url: real.get(f.url)! }));
  const quotes = dossier.quotes.flatMap((q) => {
    const pieces = q.text.split(/\.\.\.|…|\[[^\]]*\]/).map(plainLetters).filter(Boolean);
    const onPage = (url: string) => pieces.length > 0 && pieces.every((p) => at.get(url)!.includes(` ${p} `));
    const url = at.has(q.url) && onPage(q.url) ? q.url : [...at.keys()].find(onPage);
    return url ? [{ ...q, url: real.get(url)! }] : [];
  });
  return { ...dossier, facts, quotes };
}
