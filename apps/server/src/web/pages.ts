/**
 * Collects the pages a post is written from: the sources of the hero, what Wikipedia says and cites
 * about the story, and what a web search finds when that is too little.
 * Pages are read openly, under a plain name; a site that says no is left out and another one is taken.
 */
import { lookup } from 'node:dns/promises';
import { articlePart, factQueries, pageText, passages, storyKeys, type SourcePage, type WriteSubject } from '@xdao/shared';
import { searchWeb } from './search';
import { readArticle } from './wikipedia';

const PAGES = 7;
const PER_SITE = 2;
const ENOUGH_WITHOUT_SEARCH = 5;
const PAGE_CHARS = 5000;
const MIN_PAGE_CHARS = 500;
const MAX_BYTES = 3_000_000;
const AT_ONCE = 4;

/** No text of a story there, or nothing without signing in. */
const SKIP = /(^|\.)(x|twitter|facebook|instagram|tiktok|youtube|youtu|reddit|pinterest|threads|linkedin|quora)\.(com|be|net)$/;

/** Only ordinary public sites: an address found on the web must not lead into this machine or its network. */
export function publicPage(link: string): URL | null {
  try {
    const url = new URL(link);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!/^https?:$/.test(url.protocol) || url.port || url.username) return null;
    if (!/\.[a-z][a-z0-9-]+$/.test(host) || /\.(local|localhost|internal|lan|home|test)$/.test(host) || SKIP.test(host)) return null;
    return url;
  } catch {
    return null;
  }
}

/** An address inside this machine or a private network: loopback, 10.x, 172.16-31.x, 192.168.x, link-local, carrier-grade NAT, and their IPv6 kin. */
export function privateAddress(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const v6 = ip.toLowerCase();
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6);
}

/** A public name may still point into this machine or its network: the addresses behind it are looked at as well. */
async function pointsOutside(url: URL): Promise<boolean> {
  try {
    const found = await lookup(url.hostname, { all: true });
    return found.length > 0 && !found.some((a) => privateAddress(a.address));
  } catch {
    return false;
  }
}

async function load(link: string): Promise<string | null> {
  let url = publicPage(link);
  const signal = AbortSignal.timeout(20_000);
  for (let hop = 0; url && hop < 5; hop++) {
    if (!(await pointsOutside(url))) return null;
    const res = await fetch(url, { signal, redirect: 'manual', headers: { 'user-agent': 'article-reader/1.0', accept: 'text/html', 'accept-language': 'en' } });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      url = publicPage(new URL(res.headers.get('location') ?? '', url).toString());
      continue;
    }
    if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? '') || !res.body) {
      await res.body?.cancel();
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_BYTES) break;
    }
    const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
    const bytes = Buffer.concat(chunks);
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return new TextDecoder().decode(bytes);
    }
  }
  return null;
}

const siteOf = (link: string) => new URL(link).hostname.replace(/^(www|m|amp)\./, '');

/** The same article comes with and without "www" and with tails that count readers; some sites keep its number in the tail. */
export function sameArticle(link: string): string {
  const url = new URL(link);
  for (const name of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref|source$|cmp|smid)/i.test(name)) url.searchParams.delete(name);
  return `${siteOf(link)}${url.pathname.replace(/\/$/, '')}${url.search}`.toLowerCase();
}

export async function collectPages(subject: WriteSubject, sources: { url: string; title: string | null }[]): Promise<SourcePage[]> {
  const keys = storyKeys(subject);
  const want = { name: subject.heroName, keys, pages: PAGES, perSite: PER_SITE, chars: PAGE_CHARS };
  const about = keys.filter((k) => !subject.heroName.toLowerCase().includes(k.toLowerCase()));
  // The article on the person and the newspapers it cites for this story: no search is needed for those.
  const article = await readArticle(subject.heroName).catch(() => null);
  const part = article ? articlePart(article.html, about, PAGE_CHARS) : { text: '', links: [] };
  const pages = await readPages([...sources.map((s) => s.url), ...part.links.slice(0, 10)], want);
  if (article && part.text && !pages.some((p) => p.url.includes('en.wikipedia.org'))) pages.push({ url: article.url, title: article.title, date: '', text: part.text });
  if (pages.length >= ENOUGH_WITHOUT_SEARCH) return pages.slice(0, PAGES);

  const links: string[] = [];
  for (const query of factQueries(subject, sources.map((s) => s.title))) links.push(...(await searchWeb(query)).map((r) => r.url));
  const known = new Set(pages.map((p) => sameArticle(p.url)));
  return [...pages, ...(await readPages(links.filter((l) => publicPage(l) && !known.has(sameArticle(l))), { ...want, pages: PAGES - pages.length }))];
}

interface Wanted {
  /** Whose name has to stand on the page. */
  name: string;
  keys: string[];
  /** So many of the keys have to stand there too, or the page is about something else. */
  minKeys?: number;
  pages: number;
  perSite: number;
  chars: number;
}

/** Reads links in order until there are enough pages about the person. */
export async function readPages(links: string[], want: Wanted): Promise<SourcePage[]> {
  const known = new Set<string>();
  const queue = links.filter((l) => publicPage(l) && !known.has(sameArticle(l)) && known.add(sameArticle(l)));
  const pages: SourcePage[] = [];
  const perSite = new Map<string, number>();
  const surname = want.name.trim().split(/\s+/).pop()!.toLowerCase();

  const reader = async () => {
    while (queue.length > 0 && pages.length < want.pages) {
      const url = queue.shift()!;
      const site = siteOf(url);
      if ((perSite.get(site) ?? 0) >= want.perSite) continue;
      perSite.set(site, (perSite.get(site) ?? 0) + 1);
      const html = await load(url).catch(() => null);
      if (!html) continue;
      const { title, date, text } = pageText(html);
      if (text.length < MIN_PAGE_CHARS || !text.toLowerCase().includes(surname) || pages.length >= want.pages) continue;
      if (want.keys.filter((k) => text.toLowerCase().includes(k.toLowerCase())).length < Math.min(want.minKeys ?? 0, want.keys.length)) continue;
      pages.push({ url, title, date, text: passages(text, want.keys, want.chars) });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, reader));
  return pages;
}
