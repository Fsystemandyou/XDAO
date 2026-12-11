/**
 * Links heroes to Wikidata: birth year, photo, Wikipedia article, fame.
 * Uses the public Wikidata and Wikimedia APIs; no key is needed.
 */
import { fameScore, heroFacts, pageviewsRange, pickHeroEntity, sumPageviews, type WikidataEntity } from '@xdao/shared';
import { pool } from '../db';

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const PAGEVIEWS = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user';
// Wikimedia asks every client to identify itself.
const USER_AGENT = process.env.WIKIMEDIA_USER_AGENT || 'XDAO-panel/0.1 (hero lookup; contact: set WIKIMEDIA_USER_AGENT in .env)';
const TIMEOUT_MS = 20_000;
const PER_TICK = 10;
const MAX_ATTEMPTS = 3;
const PAUSE_MS = 500;

async function getJson(url: string): Promise<{ status: number; json: unknown }> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function searchEntities(name: string): Promise<string[]> {
  const params = new URLSearchParams({ action: 'wbsearchentities', search: name, language: 'en', uselang: 'en', type: 'item', limit: '5', format: 'json' });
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

/** Looks one hero up now. Used by the thread filter, which cannot wait for the background pass. */
export async function enrichHero(hero: { id: number; name: string }): Promise<boolean> {
  const entity = pickHeroEntity(await getEntities(await searchEntities(hero.name)), hero.name);
  if (!entity) {
    // Not on Wikidata under this exact name: remember that we looked.
    await pool.query('update heroes set enriched_at = now(), has_wiki = false, fame_score = 0 where id = $1', [hero.id]);
    return false;
  }

  const facts = heroFacts(entity);
  const views = facts.enwikiTitle ? await pageviews12m(facts.enwikiTitle) : 0;
  await pool.query(
    `update heroes
        set wikidata_id   = case when exists (select 1 from heroes o where o.wikidata_id = $2 and o.id <> $1) then wikidata_id else $2 end,
            birth_year    = $3,
            image_url     = $4,
            has_wiki      = $5,
            wiki_title    = $6,
            sitelinks     = $7,
            pageviews_12m = $8,
            fame_score    = $9,
            descriptor    = coalesce(descriptor, $10),
            enriched_at   = now()
      where id = $1`,
    [hero.id, facts.wikidataId, facts.birthYear, facts.imageUrl, facts.hasWiki, facts.enwikiTitle, facts.sitelinks, views, fameScore(views, facts.sitelinks), facts.descriptionRu],
  );
  return true;
}

/** Looks up a few heroes that have not been checked yet. Called from the dispatcher tick. */
export async function enrichPendingHeroes(): Promise<{ checked: number; linked: number }> {
  const result = { checked: 0, linked: 0 };
  const pending = await pool.query<{ id: number; name: string }>(
    `select id, name from heroes
      where enriched_at is null and enrich_attempts < $1
      order by id
      limit $2`,
    [MAX_ATTEMPTS, PER_TICK],
  );

  for (const hero of pending.rows) {
    await pool.query('update heroes set enrich_attempts = enrich_attempts + 1 where id = $1', [hero.id]);
    try {
      if (await enrichHero(hero)) result.linked++;
      result.checked++;
    } catch (err) {
      // Network trouble: the attempt is counted and the hero is retried on a later tick.
      console.error(`[wikidata] ${hero.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  return result;
}
