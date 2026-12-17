/** English Wikipedia through its own API: open to programs, at the pace Wikimedia asks for. */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeEntities } from '@xdao/shared';
import { getJson } from '../enrich/wikidata';
import { DiskCache } from './cache';

export interface Article {
  url: string;
  title: string;
  html: string;
}

const DAY_MS = 24 * 3_600_000;
const cache = new DiskCache(join(tmpdir(), 'xdao-wikipedia'), 3 * DAY_MS, 600);

/** Null when there is no article of that name. */
export async function readArticle(name: string): Promise<Article | null> {
  const before = await cache.get<Article>(name);
  if (before) return before;
  const params = new URLSearchParams({ action: 'parse', page: name, prop: 'text', redirects: '1', disableeditsection: '1', disabletoc: '1', format: 'json', formatversion: '2' });
  const { status, json } = await getJson(`https://en.wikipedia.org/w/api.php?${params}`);
  if (status !== 200) throw new Error(`Wikipedia: HTTP ${status}`);
  const parsed = (json as { parse?: { title?: string; text?: string } } | null)?.parse;
  if (!parsed?.title || !parsed.text) return null;
  const article = { url: `https://en.wikipedia.org/wiki/${encodeURIComponent(parsed.title.replace(/ /g, '_'))}`, title: parsed.title, html: parsed.text };
  await cache.put(name, article);
  return article;
}

/** Articles whose text has the words; a phrase in quotation marks has to stand there as it is. */
export async function searchArticles(query: string, limit: number): Promise<{ title: string; snippet: string }[]> {
  const params = new URLSearchParams({ action: 'query', list: 'search', srsearch: query, srlimit: String(limit), srprop: 'snippet', format: 'json', formatversion: '2' });
  const { status, json } = await getJson(`https://en.wikipedia.org/w/api.php?${params}`);
  if (status !== 200) throw new Error(`Wikipedia search: HTTP ${status}`);
  const found = (json as { query?: { search?: { title: string; snippet: string }[] } } | null)?.query?.search ?? [];
  return found.map((f) => ({ title: f.title, snippet: decodeEntities(f.snippet.replace(/<[^>]*>/g, '')) }));
}
