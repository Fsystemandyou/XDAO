/** A search round the panel makes itself, see packages/shared/src/leads.ts. */
import {
  articlePart,
  buildHitsPrompt,
  buildLeadsPrompt,
  buildSiftPrompt,
  buildVerifyPrompt,
  leadsSchema,
  normalizeName,
  parseLeads,
  parsePhrases,
  parseSift,
  parseVerified,
  periodOf,
  personHits,
  siftSchema,
  storyKeys,
  verifySchema,
  type FoundCandidate,
  type Lead,
  type LeadPages,
  type LeadRequest,
  type SourcePage,
} from '@xdao/shared';
import { config } from '../config';
import { generateJson, QuotaError } from '../llm';
import { publicPage, readPages } from '../web/pages';
import { searchWeb, webSearchReady } from '../web/search';
import { readArticle, searchArticles, type Article } from '../web/wikipedia';

const MAX_LEADS = 24;
const MAX_FROM_ARTICLES = 12;
/** People in one question to the model: more of them and it starts mixing up whose page is whose. */
const PEOPLE_AT_ONCE = 4;
const SIFT_AT_ONCE = 6;
const PAGES_EACH = 3;
const PAGE_CHARS = 2600;
/** The search engine is asked rarely: it stops answering otherwise. */
const SEARCHES_PER_ROUND = 6;

/** Pages about one lead: its Wikipedia article, the newspapers cited there, and a web search when that is not enough. */
async function pagesFor(lead: Lead, articles: Map<string, Promise<Article | null>>, budget: { searches: number }): Promise<LeadPages> {
  let article = articles.get(lead.name);
  if (!article) articles.set(lead.name, (article = readArticle(lead.name)));
  const own = await article;
  // Nobody without an article of their own passes the fame filter later.
  if (!own) return { lead, pages: [] };

  const keys = storyKeys({ heroName: lead.query, descriptor: null, story: '', yearPublic: null, counterpart: null }).filter((k) => !lead.name.toLowerCase().includes(k.toLowerCase()));
  const part = articlePart(own.html, keys, PAGE_CHARS);
  const pages: SourcePage[] = part.text ? [{ url: own.url, title: own.title, date: '', text: part.text }] : [];
  const read = (links: string[]) => readPages(links, { name: lead.name, keys, minKeys: 3, pages: PAGES_EACH - pages.length, perSite: 1, chars: PAGE_CHARS });
  pages.push(...(await read(part.links.slice(0, 8))));
  if (pages.length < 2 && part.links.length === 0 && budget.searches > 0 && webSearchReady()) {
    budget.searches--;
    const known = new Set(pages.map((p) => p.url));
    pages.push(...(await read((await searchWeb(lead.query.split(' ').slice(0, 10).join(' '), 8)).map((r) => r.url).filter((u) => !known.has(u)))));
  }
  return { lead, pages, cited: part.links.filter((l) => publicPage(l)).slice(0, 3) };
}

/** People whose Wikipedia articles speak of such an event: for rare stories, where memory names few. */
async function leadsFromArticles(req: LeadRequest, phrases: string[]): Promise<Lead[]> {
  const hits = [];
  for (const phrase of phrases) hits.push(...(await searchArticles(phrase, 15).catch(() => [])));
  const people = personHits(hits);
  if (people.length === 0) return [];
  return parseLeads((await generateJson(buildHitsPrompt(req, people), leadsSchema(), 'hero_hits')).text, req);
}

/** Null when nothing could be read for this round: the models then search themselves, as before. */
export async function searchByLeads(req: Omit<LeadRequest, 'max'>): Promise<(FoundCandidate & { period: string })[] | null> {
  if (!config.ownHeroSearch) return null;
  const started = Date.now();
  const ask = { ...req, max: MAX_LEADS };
  const named = (await generateJson(buildLeadsPrompt(ask), leadsSchema(), 'hero_leads')).text;
  const leads = parseLeads(named, ask);
  if (req.mode === 'similar_plot') leads.push(...(await leadsFromArticles({ ...ask, exclude: [...req.exclude, ...leads.map((l) => l.name)], max: MAX_FROM_ARTICLES }, parsePhrases(named))));
  if (leads.length === 0) return null;

  const articles = new Map<string, Promise<Article | null>>();
  const budget = { searches: SEARCHES_PER_ROUND };
  let silent = 0;
  const read = await Promise.all(
    leads.map((lead) =>
      pagesFor(lead, articles, budget).catch((err) => {
        silent++;
        console.error(`[нити] ${lead.name}: ${err instanceof Error ? err.message : String(err)}`);
        return { lead, pages: [] } as LeadPages;
      }),
    ),
  );
  // Wikipedia did not answer about most of them: this is not "nobody was found".
  if (silent * 2 > leads.length) return null;
  // Two sources are asked of every hero later on.
  const withPages = read.filter((g) => g.pages.length + (g.cited?.length ?? 0) >= 2 && g.pages.length > 0);

  const inGroups = (list: LeadPages[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
  // A failed first pass throws nobody out: the second one decides anyway.
  const sifted = await Promise.all(
    inGroups(withPages, SIFT_AT_ONCE).map(async (group) => {
      try {
        const answer = (await generateJson(buildSiftPrompt(req.plot, group), siftSchema(), 'hero_sift')).text;
        return parseSift(answer, group);
      } catch (err) {
        if (err instanceof QuotaError) throw err;
        return group;
      }
    }),
  );
  const likely = sifted.flat();
  const groups = inGroups(likely, PEOPLE_AT_ONCE);
  const answers = await Promise.allSettled(groups.map(async (group) => parseVerified((await generateJson(buildVerifyPrompt(req, group), verifySchema(), 'hero_check')).text, group)));
  const failed = answers.filter((a) => a.status === 'rejected');
  for (const f of failed) console.error(`[нити] проверка героев: ${f.reason instanceof Error ? f.reason.message : String(f.reason)}`);
  if (groups.length > 0 && failed.length === groups.length) throw failed[0]!.reason;

  // A film's article may lead to a person who was found before.
  const taken = new Set(req.mode === 'similar_plot' ? req.exclude.map(normalizeName) : []);
  const heroes = answers
    .flatMap((a) => (a.status === 'fulfilled' ? a.value : []))
    .filter((h) => req.mode !== 'similar_plot' || (!taken.has(normalizeName(h.name)) && taken.add(normalizeName(h.name))));
  console.log(`${new Date().toISOString()} [нити] свой поиск: имён ${leads.length}, со страницами ${withPages.length}, похожи ${likely.length}, подошли ${heroes.length}, за ${Math.round((Date.now() - started) / 1000)} с`);
  return heroes.map((h) => ({ ...h, period: periodOf(h.yearPublic, req.periods) }));
}
