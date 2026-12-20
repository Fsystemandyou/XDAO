/**
 * Links heroes to Wikidata: birth year, photo, Wikipedia article, fame.
 * Uses the public Wikidata and Wikimedia APIs; no key is needed.
 */
import { bestKnown, fameScore, heroFacts, namesakes, pageviewsRange, parsePeople, peopleQuery, sumPageviews, type WikidataEntity } from '@xdao/shared';
import { pool } from '../db';
import { isBusy, retryDelayMs } from './pace';

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const PAGEVIEWS = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user';
// Wikimedia asks every client to identify itself.
const USER_AGENT = process.env.WIKIMEDIA_USER_AGENT || 'hero-lookup/0.1 (editorial tool; contact: set WIKIMEDIA_USER_AGENT in .env)';
const TIMEOUT_MS = 20_000;
const PER_TICK = 10;
const MAX_ATTEMPTS = 3;

/** At least this long between two requests: faster than that Wikidata starts to refuse, and waiting that out takes longer. */
const GAP_MS = 1000;
let lastRequestAt = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks one thing after another: the pause after a refusal holds for everybody, not only for the one refused. */
let line: Promise<unknown> = Promise.resolve();
export function getJson(url: string): Promise<{ status: number; json: unknown }> {
  const answer = line.then(() => ask(url));
  line = answer.catch(() => undefined);
  return answer;
}

/** One request at an even pace. "Too many requests" is waited out the way the server asks. */
async function ask(url: string): Promise<{ status: number; json: unknown }> {
  for (let attempt = 1; ; attempt++) {
    const at = Math.max(Date.now(), lastRequestAt + GAP_MS);
    lastRequestAt = at;
    await sleep(at - Date.now());
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const delay = isBusy(res.status) ? retryDelayMs(attempt, res.headers.get('retry-after')) : null;
    if (delay === null) return { status: res.status, json: await res.json().catch(() => null) };
    await res.body?.cancel().catch(() => undefined);
    await sleep(delay);
  }
}

async function searchEntities(name: string): Promise<string[]> {
  const params = new URLSearchParams({ action: 'wbsearchentities', search: name, language: 'en', uselang: 'en', type: 'item', limit: '10', format: 'json' });
  const { status, json } = await getJson(`${WIKIDATA}?${params}`);
  if (status !== 200) throw new Error(`Wikidata search: HTTP ${status}`);
  const found = (json as { search?: { id?: string }[] } | null)?.search ?? [];
  return found.map((f) => f.id).filter((id): id is string => typeof id === 'string');
}

async function getEntities(ids: string[]): Promise<WikidataEntity[]> {
  if (ids.length === 0) return [];
  const params = new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|aliases|descriptions|claims|sitelinks', format: 'json' });
  const { status, json } = await getJson(`${WIKIDATA}?${params}`);
  if (status !== 200) throw new Error(`Wikidata entities: HTTP ${status}`);
  const entities = (json as { entities?: Record<string, WikidataEntity> } | null)?.entities ?? {};
  // Keep the search order: the first good match wins.
  return ids.map((id) => entities[id]).filter((e): e is WikidataEntity => Boolean(e));
}

async function pageviews12m(title: string): Promise<number> {
  const { start, end } = pageviewsRange(new Date());
  const { status, json } = await getJson(`${PAGEVIEWS}/${encodeURIComponent(title.replace(/ /g, '_'))}/monthly/${start}/${end}`);
  if (status === 404) return 0; // no views recorded
  if (status !== 200) throw new Error(`Pageviews: HTTP ${status}`);
  return sumPageviews(json);
}

const QUERY = 'https://query.wikidata.org/sparql';
/** Of people with a common name the first few are enough: they are in the order of how many Wikipedias write about them. */
const NAMESAKES = 8;
/** As many ids as wbgetentities takes at once. */
const IDS_AT_ONCE = 50;

/**
 * Everybody who could be the hero, for a whole list of names. Without a contact address Wikidata
 * answers ten requests a minute, so the list is asked about in two requests and not in two per name.
 * null: Wikidata did not answer about this one.
 */
export async function findPeople(list: { name: string; storyYear: number | null }[]): Promise<(WikidataEntity[] | null)[]> {
  if (list.length === 0) return [];
  let ids = new Map<string, string[]>();
  try {
    const { status, json } = await getJson(`${QUERY}?${new URLSearchParams({ format: 'json', query: peopleQuery([...new Set(list.map((l) => l.name))]) })}`);
    if (status !== 200) throw new Error(`Wikidata query: HTTP ${status}`);
    ids = parsePeople(json, NAMESAKES);
  } catch (err) {
    console.error(`[wikidata] спрашиваю по одному: ${err instanceof Error ? err.message : String(err)}`);
  }
  const all = [...new Set([...ids.values()].flat())];
  const entities = new Map<string, WikidataEntity>();
  try {
    for (let i = 0; i < all.length; i += IDS_AT_ONCE) for (const e of await getEntities(all.slice(i, i + IDS_AT_ONCE))) entities.set(e.id, e);
  } catch (err) {
    console.error(`[wikidata] ${err instanceof Error ? err.message : String(err)}`);
    return list.map(() => null);
  }

  const out: (WikidataEntity[] | null)[] = [];
  for (const l of list) {
    const found = (ids.get(l.name.replace(/\s+/g, ' ').trim()) ?? []).map((id) => entities.get(id)).filter((e): e is WikidataEntity => Boolean(e));
    if (found.length > 0) out.push(namesakes(found, l.name, l.storyYear));
    // The query wants the name letter by letter. The search also finds it without accents or in another case.
    else out.push(await findNamesakes(l.name, l.storyYear).catch((err) => {
      console.error(`[wikidata] ${l.name}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }));
  }
  return out;
}

/** The same for one name, through the ordinary search. */
async function findNamesakes(name: string, storyYear: number | null): Promise<WikidataEntity[]> {
  return namesakes(await getEntities(await searchEntities(name)), name, storyYear);
}

/**
 * Stores who the hero is; null: nobody on Wikidata fits. `onlyPending`: the caller knows the name alone and
 * must not overwrite what a thread, which has read the story, has stored meanwhile.
 */
export async function enrichHero(hero: { id: number; name: string }, entity: WikidataEntity | null, onlyPending = false): Promise<boolean> {
  const still = onlyPending ? ' and enriched_at is null' : '';
  if (!entity) {
    // Not on Wikidata under this exact name: remember that we looked. What an earlier look took
    // from a namesake goes away.
    await pool.query(
      `update heroes set enriched_at = now(), has_wiki = false, fame_score = 0, birth_year = null, image_url = null, wikidata_id = null,
                         wiki_title = null, sitelinks = null, pageviews_12m = null where id = $1${still}`,
      [hero.id],
    );
    return false;
  }

  const facts = heroFacts(entity);
  const views = facts.enwikiTitle ? await pageviews12m(facts.enwikiTitle) : 0;
  await pool.query(
    `update heroes
        -- Another row holds this person already: the facts are written all the same, and the number this row had
        -- before belonged to somebody else, so it is not kept beside them.
        set wikidata_id   = case when exists (select 1 from heroes o where o.wikidata_id = $2 and o.id <> $1) then null else $2 end,
            birth_year    = $3,
            image_url     = $4,
            has_wiki      = $5,
            wiki_title    = $6,
            sitelinks     = $7,
            pageviews_12m = $8,
            fame_score    = $9,
            descriptor    = coalesce(descriptor, $10),
            enriched_at   = now()
      where id = $1${still}`,
    [hero.id, facts.wikidataId, facts.birthYear, facts.imageUrl, facts.hasWiki, facts.enwikiTitle, facts.sitelinks, views, fameScore(views, facts.sitelinks), facts.description],
  );
  return true;
}

/** Wikidata answered about nobody: it is left alone until this time. */
let silentUntil = 0;
const SILENT_MS = 10 * 60_000;

/** Looks up a few heroes that have not been checked yet. Called from the dispatcher tick. */
export async function enrichPendingHeroes(): Promise<{ checked: number; linked: number }> {
  const result = { checked: 0, linked: 0 };
  if (Date.now() < silentUntil) return result;
  const pending = await pool.query<{ id: number; name: string; storyYear: number | null }>(
    `select id, name, (select max(c.year_public) from candidates c where c.hero_id = heroes.id) as "storyYear" from heroes
      where enriched_at is null and enrich_attempts < $1
      order by id
      limit $2`,
    [MAX_ATTEMPTS, PER_TICK],
  );

  const people = await findPeople(pending.rows);
  // Not one answer: Wikidata is away or has had enough of us, and that is not the heroes' fault. On 15.12.2026 three
  // ticks of "too many requests" used up all three attempts of two heroes, and their cards stayed without a face,
  // an age and a fame for thirteen hours. Nobody's attempt is counted, and it is asked again in ten minutes.
  if (pending.rows.length > 0 && people.every((p) => !p)) {
    silentUntil = Date.now() + SILENT_MS;
    return result;
  }
  for (const [i, hero] of pending.rows.entries()) {
    const { rowCount } = await pool.query('update heroes set enrich_attempts = enrich_attempts + 1 where id = $1 and enriched_at is null', [hero.id]);
    if (!rowCount) continue; // A thread has looked this one up meanwhile.
    const found = people[i];
    if (!found) continue; // No answer: the attempt is counted and the hero is retried on a later tick.
    try {
      if (await enrichHero(hero, bestKnown(found), true)) result.linked++;
      result.checked++;
    } catch (err) {
      // Network trouble: the attempt is counted and the hero is retried on a later tick.
      console.error(`[wikidata] ${hero.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}
