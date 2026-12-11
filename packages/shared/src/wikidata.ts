/**
 * Reading Wikidata and Wikipedia answers about a hero. Network calls live in the
 * server; this file only interprets the JSON, so it can be tested on saved samples.
 */
import { normalizeName } from './names';

/** The parts of a Wikidata entity (wbgetentities) that are used. */
export interface WikidataEntity {
  id: string;
  labels?: Record<string, { value: string }>;
  aliases?: Record<string, { value: string }[]>;
  descriptions?: Record<string, { value: string }>;
  claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;
  sitelinks?: Record<string, { title: string }>;
}

export interface HeroFacts {
  wikidataId: string;
  birthYear: number | null;
  /** Thumbnail from Wikimedia Commons, or null. */
  imageUrl: string | null;
  /** Number of Wikipedia language editions with an article. */
  sitelinks: number;
  hasWiki: boolean;
  /** Title of the English Wikipedia article, used to read page views. */
  enwikiTitle: string | null;
  descriptionRu: string | null;
}

const HUMAN = 'Q5';

function claimValues(entity: WikidataEntity, property: string): unknown[] {
  return (entity.claims?.[property] ?? []).map((c) => c.mainsnak?.datavalue?.value).filter((v) => v !== undefined);
}

export function isHuman(entity: WikidataEntity): boolean {
  return claimValues(entity, 'P31').some((v) => (v as { id?: string } | null)?.id === HUMAN);
}

/** True when one of the entity's names in any language equals `name` after normalisation. */
export function nameMatches(entity: WikidataEntity, name: string): boolean {
  const wanted = normalizeName(name);
  if (!wanted) return false;
  const names = [
    ...Object.values(entity.labels ?? {}).map((l) => l.value),
    ...Object.values(entity.aliases ?? {}).flatMap((list) => list.map((a) => a.value)),
  ];
  return names.some((n) => normalizeName(n) === wanted);
}

/**
 * Picks the entity for a hero from search candidates, in search order.
 * Strict on purpose: it must be a human and carry exactly this name. A wrong
 * match would attach a stranger's birth year and photo, so no match is better.
 */
export function pickHeroEntity(candidates: WikidataEntity[], name: string): WikidataEntity | null {
  return candidates.find((e) => isHuman(e) && nameMatches(e, name)) ?? null;
}

function birthYear(entity: WikidataEntity): number | null {
  for (const value of claimValues(entity, 'P569')) {
    // Wikidata time looks like "+1990-08-15T00:00:00Z".
    const match = /^[+-]?(\d{4})-/.exec((value as { time?: string } | null)?.time ?? '');
    if (match) return Number(match[1]);
  }
  return null;
}

function imageUrl(entity: WikidataEntity): string | null {
  const file = claimValues(entity, 'P18').find((v): v is string => typeof v === 'string');
  if (!file) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=160`;
}

export function heroFacts(entity: WikidataEntity): HeroFacts {
  const links = Object.keys(entity.sitelinks ?? {}).filter((k) => /^[a-z_]+wiki$/.test(k) && k !== 'commonswiki');
  return {
    wikidataId: entity.id,
    birthYear: birthYear(entity),
    imageUrl: imageUrl(entity),
    sitelinks: links.length,
    hasWiki: links.includes('enwiki') || links.includes('ruwiki'),
    enwikiTitle: entity.sitelinks?.enwiki?.title ?? null,
    descriptionRu: entity.descriptions?.ru?.value ?? null,
  };
}

/** Sums the monthly view counts of a Wikimedia page views answer. */
export function sumPageviews(answer: unknown): number {
  const items = (answer as { items?: { views?: number }[] } | null)?.items;
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum, item) => sum + (typeof item.views === 'number' ? item.views : 0), 0);
}

/** First and last day of the last twelve full months, as the page views API wants them (YYYYMMDD). */
export function pageviewsRange(now: Date): { start: string; end: string } {
  const fmt = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)); // last day of the previous month
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1));
  return { start: fmt(start), end: fmt(end) };
}

/**
 * Fame on a 0–100 scale from two public numbers: English Wikipedia views over
 * twelve months and the number of language editions with an article.
 * Views carry most of the weight (logarithmic: 10 thousand views ≈ 40, a million ≈ 70,
 * ten million ≈ 85); language editions add up to 15.
 */
export function fameScore(pageviews12m: number, sitelinks: number): number {
  const views = Math.min(85, Math.max(0, (Math.log10(Math.max(1, pageviews12m)) - 1.33) * 15));
  const reach = Math.min(15, Math.max(0, sitelinks) * 0.25);
  return Math.round(views + reach);
}
