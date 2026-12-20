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
  siftRefusals,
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
import { note } from './journal';

/** A post the niche has had about a person within the repeat window. */
export interface Repeat {
  /** The normalised name. */
  key: string;
  author: string;
  postedAt: Date;
  views: number | null;
}

/** From so many views a post of the niche counts as a hit. */
const HIT_VIEWS = 100_000;

export function repeatNote(name: string, r: Repeat, now = Date.now()): string {
  const days = Math.floor((now - r.postedAt.getTime()) / 86_400_000);
  return `${name}: ${(r.views ?? 0) >= HIT_VIEWS ? 'залёт в нише' : 'недавно постили'} @${r.author}${r.views === null ? '' : ` · ${r.views.toLocaleString('ru-RU')}`} · ${days === 0 ? 'сегодня' : `${days} дн. назад`}`;
}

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
export async function searchByLeads(req: Omit<LeadRequest, 'max'>, repeats?: (names: string[]) => Promise<Repeat[]>): Promise<(FoundCandidate & { period: string })[] | null> {
  if (!config.ownHeroSearch) return null;
  const started = Date.now();
  const ask = { ...req, max: MAX_LEADS };
  const named = (await generateJson(buildLeadsPrompt(ask), leadsSchema(), 'hero_leads')).text;
  let leads = parseLeads(named, ask);
  if (req.mode === 'similar_plot') leads.push(...(await leadsFromArticles({ ...ask, exclude: [...req.exclude, ...leads.map((l) => l.name)], max: MAX_FROM_ARTICLES }, parsePhrases(named))));
  if (leads.length === 0) return null;
  await note('info', `ИИ предложил ${leads.length}: ${leads.map((l) => l.name).join(', ')}${req.exclude.length > 0 ? ` (уже были: ${req.exclude.slice(0, 12).join(', ')})` : ''}`);
  // Whom the niche has just written about is turned down before his pages are read and paid for.
  const known = new Map((await repeats?.(leads.map((l) => l.name)))?.map((r) => [r.key, r]));
  for (const l of leads) if (known.has(normalizeName(l.name))) await note('drop', repeatNote(l.name, known.get(normalizeName(l.name))!));
  leads = leads.filter((l) => !known.has(normalizeName(l.name)));
  if (leads.length === 0) return [];
  await note('info', `Читаю страницы о ${leads.length}: Википедия, газеты, поиск`);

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

  for (const g of read) if (!withPages.includes(g)) await note('drop', `${g.lead.name}: не нашлось двух источников`);

  const inGroups = (list: LeadPages[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
  const refusals: string[] = [];
  // A failed first pass throws nobody out: the second one decides anyway.
  const sifted = await Promise.all(
    inGroups(withPages, SIFT_AT_ONCE).map(async (group) => {
      try {
        const answer = (await generateJson(buildSiftPrompt(req.plot, group), siftSchema(), 'hero_sift')).text;
        refusals.push(...siftRefusals(answer));
        return parseSift(answer, group);
      } catch (err) {
        if (err instanceof QuotaError) throw err;
        return group;
      }
    }),
  );
  const likely = sifted.flat();
  for (const r of refusals) await note('drop', r);
  if (likely.length > 0) await note('info', `Сверяю историю с источниками: ${likely.map((g) => g.lead.name).join(', ')}`);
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
  // Why a round brought few: who had no pages, whom the first pass threw out and for what, whom the second one did not take.
  const passed = new Set(heroes.map((h) => normalizeName(h.name)));
  const lost = [
    ['без страниц', read.filter((g) => !withPages.includes(g)).map((g) => g.lead.name)],
    ['отсеяны', refusals],
    ['не прошли проверку', likely.map((g) => g.lead.name).filter((name) => !passed.has(normalizeName(name)))],
  ] as const;
  for (const name of lost[2][1]) await note('drop', `${name}: история не подтвердилась источниками`);
  for (const [what, names] of lost) if (names.length > 0) console.log(`[нити] свой поиск, ${what} (${names.length}): ${names.join('; ').slice(0, 1500)}`);
  return heroes.map((h) => ({ ...h, period: periodOf(h.yearPublic, req.periods) }));
}
