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
  /** Who the person is, in a few words: in Russian when Wikidata has it, otherwise in English. */
  description: string | null;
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
 * Picks the entity for a hero from search candidates.
 * Strict on purpose: it must be a human, carry exactly this name and live in the time of the story. A wrong
 * match would attach a stranger's birth year and photo, so no match is better.
 */
export function pickHeroEntity(candidates: WikidataEntity[], name: string, storyYear: number | null = null): WikidataEntity | null {
  return bestKnown(namesakes(candidates, name, storyYear));
}

/** Everybody who carries this name, lived at the time and has at least one Wikipedia article. */
export function namesakes(candidates: WikidataEntity[], name: string, storyYear: number | null = null): WikidataEntity[] {
  return candidates.filter((e) => isHuman(e) && nameMatches(e, name) && fits(e, storyYear) && articles(e) > 0);
}

export function bestKnown(fitting: WikidataEntity[]): WikidataEntity | null {
  // Stories are about people somebody has heard of: of several namesakes the best known one. An equal one keeps the search order.
  return fitting.reduce<WikidataEntity | null>((best, e) => (best === null || articles(e) > articles(best) ? e : best), null);
}

/** One line about a person for the question "is it the hero of this story?". */
export function describeEntity(entity: WikidataEntity): string {
  const born = birthYear(entity);
  const died = yearOf(entity, 'P570');
  const said = [entity.descriptions?.en?.value ?? entity.descriptions?.ru?.value ?? 'no description', born && `born ${born}`, died && `died ${died}`, entity.sitelinks?.enwiki && `Wikipedia: "${entity.sitelinks.enwiki.title}"`];
  return said.filter(Boolean).join(', ').replace(/\s+/g, ' ').slice(0, 250);
}

/** In how many languages Wikipedia has an article. Zero: a person from a genealogy or a library catalogue. */
const articles = (entity: WikidataEntity) => wikipedias(entity).length;

const wikipedias = (entity: WikidataEntity) => Object.keys(entity.sitelinks ?? {}).filter((k) => /^[a-z_]+wiki$/.test(k) && k !== 'commonswiki');

const OLDEST = 105;
/** A story can come out after the hero's death, but not many years later. */
const YEARS_AFTER_DEATH = 5;
/** Without a year the post may be about a star of the past, so long as it is a star: this many Wikipedias write about it. */
const LEGEND_SITELINKS = 25;

/** Could a person with these dates be the hero of a story that became public in this year? */
export function couldLive(born: number | null, died: number | null, storyYear: number | null): boolean {
  const year = storyYear ?? new Date().getUTCFullYear();
  if (born !== null && (born > year || Math.min(year, died ?? year) - born > OLDEST)) return false;
  return storyYear === null || died === null || year - died <= YEARS_AFTER_DEATH;
}

/** A namesake from another time is worse than nobody: it brings a stranger's photo and age. */
function fits(entity: WikidataEntity, storyYear: number | null): boolean {
  const born = birthYear(entity);
  const died = yearOf(entity, 'P570');
  if (!couldLive(born, died, storyYear)) return false;
  if (storyYear !== null || died === null || new Date().getUTCFullYear() - died <= 30) return true;
  return articles(entity) >= LEGEND_SITELINKS;
}

const birthYear = (entity: WikidataEntity) => yearOf(entity, 'P569');

function yearOf(entity: WikidataEntity, property: 'P569' | 'P570'): number | null {
  for (const value of claimValues(entity, property)) {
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
  const links = wikipedias(entity);
  return {
    wikidataId: entity.id,
    birthYear: birthYear(entity),
    imageUrl: imageUrl(entity),
    sitelinks: links.length,
    hasWiki: links.includes('enwiki') || links.includes('ruwiki'),
    enwikiTitle: entity.sitelinks?.enwiki?.title ?? null,
    // The year of birth is shown beside it from its own field.
    description: (entity.descriptions?.ru?.value ?? entity.descriptions?.en?.value ?? '').replace(/\s*\((?:born|b\.|род\.)[^)]*\)/gi, '').trim() || null,
  };
}

/** A query for Wikidata's query service: every person who carries exactly one of these names and has an article somewhere. */
export function peopleQuery(names: string[]): string {
  // "mul" is the label for all languages at once, where Wikidata now keeps most people's names.
  const values = names.flatMap((n) => ['en', 'mul'].map((lang) => `${JSON.stringify(n.replace(/\s+/g, ' ').trim())}@${lang}`)).join(' ');
  return `SELECT DISTINCT ?name ?p ?n WHERE { VALUES ?name { ${values} } { ?p rdfs:label ?name } UNION { ?p skos:altLabel ?name } ?p wdt:P31 wd:${HUMAN} ; wikibase:sitelinks ?n . FILTER(?n > 0) } LIMIT 1000`;
}

/** The answer to peopleQuery: for each name the ids, the best known first, at most `max`. */
export function parsePeople(answer: unknown, max: number): Map<string, string[]> {
  type Cell = { value?: string };
  const rows = (answer as { results?: { bindings?: { name?: Cell; p?: Cell; n?: Cell }[] } } | null)?.results?.bindings;
  if (!Array.isArray(rows)) throw new Error('Wikidata: ответ не прочитался');
  const links = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const id = /\/(Q\d+)$/.exec(row.p?.value ?? '')?.[1];
    const name = row.name?.value;
    if (!id || !name) continue;
    if (!links.has(name)) links.set(name, new Map());
    links.get(name)!.set(id, Number(row.n?.value ?? 0));
  }
  return new Map([...links].map(([name, ids]) => [name, [...ids].sort((a, b) => b[1] - a[1]).slice(0, max).map(([id]) => id)]));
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
