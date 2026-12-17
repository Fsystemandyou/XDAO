/**
 * Step 3 of a thread: search agents look for other people with the same story.
 * One agent per period. The prompt, the answer format and the checks on the answer.
 */
import { extractJson } from './json';
import { MINOR_RULE } from './labeling';
import { normalizeName } from './names';
import type { PlotLevel, SearchPeriod } from './plot';
import type { ThreadMode } from './types';

export interface CandidateSource {
  url: string;
  title: string | null;
}

export interface FoundCandidate {
  name: string;
  /** One or two sentences in Russian. */
  story: string;
  yearPublic: number | null;
  counterpart: string | null;
  involvesMinor: boolean;
  sources: CandidateSource[];
}

export interface SearchRequest {
  plot: PlotLevel;
  period: SearchPeriod;
  mode: ThreadMode;
  /** The source post's hero: excluded in "similar plot" mode, the subject in "same hero" mode. */
  heroName: string | null;
  /** People already found or known: do not return them again. */
  exclude: string[];
  /** People the niche wrote about lately: the filter refuses them. */
  recent?: string[];
  max: number;
}

/** What is written down about a found person, whoever searched. */
const itemRules = (sources: string) => `For every item return:
- "name": the person's full, commonly used name in English.
- "story": what happened, in Russian, 3 to 5 sentences: who the person is and what they are known for, what exactly happened with the key fact (sum, year, who did what), how it ended. Keep every other name (people, shows, publications) in its original spelling, in Latin letters: "Josh Pieters", not a Russian transcription.
- "year_public": the year the story became public, as a number, or null if unknown.
- "counterpart": the other side of the story (person or company) in its original spelling, or null.
- "involves_minor": ${MINOR_RULE}.
- "sources": ${sources}.`;

/** The same demands when the pages are already there. */
export const candidateRules = (years: string, sources: string) => `Rules:
- The story became public ${years}.
- Only true stories reported by reliable media or told by the person on record. An accusation stays an accusation: say who makes it.
- Nobody who was under 18 at the time of the story.

${itemRules(sources)}`;

export function buildSearchPrompt(req: SearchRequest): string {
  const checks = req.plot.mustHave.map((c) => `- ${c}`).join('\n') || '- (none)';
  const exclude = req.exclude.length > 0 ? req.exclude.join('; ') : '(nobody)';
  const found = new Set(req.exclude.map(normalizeName));
  const leads = req.mode === 'similar_plot' ? req.plot.examples.filter((name) => !found.has(normalizeName(name))) : [];
  const task =
    req.mode === 'same_hero' && req.heroName
      ? `Find OTHER true, notable stories about ${req.heroName} that became public between ${req.period.from} and ${req.period.to}. Each story is a separate item; "name" is always "${req.heroName}".`
      : `Find up to ${req.max} real, well-known public figures to whom the same story pattern happened, where the story became public between ${req.period.from} and ${req.period.to}.`;

  return `You are a research assistant for an editorial team. Use web search for this task and open the pages you rely on.

${task}

Story pattern: ${req.plot.plot}
What to look for: ${req.plot.searchTemplate}
A story counts only if it passes these checks:
${checks}

Do not return these people: ${exclude}
${req.mode === 'similar_plot' && req.recent?.length ? `The editors wrote about these people in the last weeks, so they are of no use either: ${req.recent.join('; ')}\n` : ''}${leads.length > 0 ? `
Names that came to mind and were not checked: ${leads.join('; ')}. They may be wrong, or belong to other years. Check the ones that fall into this period like anybody else, and look for other people too.
` : ''}
Rules:
${req.mode === 'similar_plot' ? `- The person must be widely known: somebody with an English Wikipedia article of their own that many people read. Everybody else is dropped afterwards, however good the story is, so check this first and spend the search on better known people.
` : ''}- Only true stories reported by reliable media or told by the person on record. Never invent a story, a quote, a number or a link. If you are not sure, leave the person out.
- Nobody who was under 18 at the time of the story.
- For every item give at least two different source links that confirm it. Use only links you actually found; an item without real links must be left out.
- Returning fewer items, or none, is fine.

${itemRules('a list of {"url", "title"}')}`;
}

export function searchJsonSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      candidates: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            story: { type: 'string' },
            year_public: { type: ['integer', 'null'] },
            counterpart: { type: ['string', 'null'] },
            involves_minor: { type: 'boolean' },
            sources: {
              type: 'array',
              items: {
                type: 'object',
                properties: { url: { type: 'string' }, title: { type: ['string', 'null'] } },
                required: ['url'],
              },
            },
          },
          required: ['name', 'story', 'year_public', 'counterpart', 'involves_minor', 'sources'],
        },
      },
    },
    required: ['candidates'],
  };
}

const MAX_PER_AGENT = 10;
const MAX_SOURCES = 6;

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || /^(null|none|n\/a|unknown|нет|-)$/i.test(text)) return null;
  return text.slice(0, max);
}

function cleanSources(value: unknown): CandidateSource[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: CandidateSource[] = [];
  for (const item of value) {
    const raw = typeof item === 'string' ? item : (item as { url?: unknown } | null)?.url;
    if (typeof raw !== 'string') continue;
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    url.hash = '';
    const key = url.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: key, title: typeof item === 'object' && item !== null ? clean((item as { title?: unknown }).title, 200) : null });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/**
 * Checks a search agent's answer. The agent is not trusted: items without a
 * name or a story are dropped, links must be real web addresses, excluded and
 * repeated people are removed. Whether a candidate is good enough is decided
 * later by screenCandidate, not here.
 */
export function parseCandidates(answer: unknown, exclude: string[], now: Date = new Date()): FoundCandidate[] {
  let data = answer;
  if (typeof data === 'string') data = extractJson(data);
  const list: unknown = Array.isArray(data) ? data : (data as { candidates?: unknown } | null | undefined)?.candidates;
  if (!Array.isArray(list)) return [];

  const taken = new Set(exclude.map(normalizeName));
  const out: FoundCandidate[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as Record<string, unknown>;
    const name = clean(row.name, 120);
    const story = clean(row.story, 1400);
    if (!name || !story) continue;

    const key = normalizeName(name);
    if (!key || taken.has(key)) continue;
    taken.add(key);

    const year = typeof row.year_public === 'number' ? Math.trunc(row.year_public) : Number.parseInt(String(row.year_public ?? ''), 10);
    out.push({
      name,
      story,
      yearPublic: Number.isFinite(year) && year >= 1900 && year <= now.getUTCFullYear() + 1 ? year : null,
      counterpart: clean(row.counterpart, 160),
      // Anything other than an explicit false counts as "may involve a minor".
      involvesMinor: row.involves_minor !== false,
      sources: cleanSources(row.sources),
    });
    if (out.length >= MAX_PER_AGENT) break;
  }
  return out;
}

/** Joins the answers of several agents. The same person found twice is kept once, with the better-sourced story. */
export function mergeCandidates(lists: FoundCandidate[][]): FoundCandidate[] {
  const byName = new Map<string, FoundCandidate>();
  for (const candidate of lists.flat()) {
    const key = normalizeName(candidate.name);
    const existing = byName.get(key);
    if (!existing || candidate.sources.length > existing.sources.length) byName.set(key, candidate);
  }
  return [...byName.values()];
}

/** How many accepted heroes a thread needs, and how many search rounds it may spend. */
export const THREAD_TARGET_HEROES = 5;
export const THREAD_MAX_ROUNDS = 3;
/** For how many heroes of a thread, the best known first, a clip is looked for without being asked. */
export const CLIP_HEROES = 6;

export type RoundOutcome = 'done' | 'next_round' | 'partial' | 'failed';

/** What a thread does after a search round, or when its time is up. */
export function afterRound(accepted: number, round: number, deadlinePassed: boolean): RoundOutcome {
  if (accepted >= THREAD_TARGET_HEROES) return 'done';
  if (!deadlinePassed && round < THREAD_MAX_ROUNDS) return 'next_round';
  return accepted > 0 ? 'partial' : 'failed';
}
