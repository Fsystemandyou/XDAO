/**
 * Steps 3 and 4 of a thread: a swarm of search agents (one per period) finds
 * candidates, then plain code decides which of them may go on.
 */
import {
  buildSearchPrompt,
  mergeCandidates,
  normalizeName,
  parseCandidates,
  plotForRound,
  screenCandidate,
  searchJsonSchema,
  searchPeriods,
  THREAD_MAX_ROUNDS,
  type FoundCandidate,
  type PlotAnalysis,
  type PlotLevel,
  type ThreadMode,
} from '@xdao/shared';
import { pool } from '../db';
import { heroFor, whoIsWho, type Identity } from '../enrich/identity';
import { generateSearchJson, QuotaError } from '../llm';
import { searchByLeads } from './leads';

const PER_AGENT = 6;
/** With fewer heroes than this after the last round, the search agents are sent out after all: they cost ten times more, but find the rare ones. */
const TOO_FEW = 3;

export interface ThreadContext {
  id: number;
  nicheId: number;
  mode: ThreadMode;
  round: number;
  sourcePostId: string | null;
  heroName: string | null;
  plot: PlotAnalysis;
  minStoryYear: number;
  repeatWindowDays: number;
  minFame: number;
}

export interface RoundResult {
  found: number;
  accepted: number;
  /** True when every agent stopped on an exhausted quota: the round should be retried later. */
  quotaHit: boolean;
}

/** The panel's own search; when it cannot serve, one agent per period searches the web, all at the same time. */
async function searchRound(ctx: ThreadContext, plot: PlotLevel, exclude: string[], recent: string[], agents: boolean): Promise<{ candidates: (FoundCandidate & { period: string })[]; quotaHit: boolean; byAgents: boolean }> {
  const periods = searchPeriods(new Date(), ctx.minStoryYear);
  try {
    const own = agents ? null : await searchByLeads({ plot, periods, mode: ctx.mode, heroName: ctx.heroName, exclude, recent });
    if (own) return { candidates: own, quotaHit: false, byAgents: false };
  } catch (err) {
    if (err instanceof QuotaError) return { candidates: [], quotaHit: true, byAgents: false };
    console.error(`[thread ${ctx.id}] свой поиск не удался, ищет ИИ: ${err instanceof Error ? err.message : String(err)}`);
  }
  const answers = await Promise.allSettled(
    periods.map(async (period) => {
      const { text } = await generateSearchJson(
        buildSearchPrompt({ plot, period, mode: ctx.mode, heroName: ctx.heroName, exclude, recent, max: PER_AGENT }),
        searchJsonSchema(),
      );
      // In "same hero" mode every item carries the hero's own name, so the name must not be excluded.
      const skip = ctx.mode === 'same_hero' ? [] : exclude;
      return parseCandidates(text, skip).map((c) => ({ ...c, period: period.label }));
    }),
  );

  const lists: (FoundCandidate & { period: string })[][] = [];
  let quota = 0;
  for (const answer of answers) {
    if (answer.status === 'fulfilled') lists.push(answer.value);
    else if (answer.reason instanceof QuotaError) quota++;
    else console.error(`[thread ${ctx.id}] поисковый агент: ${answer.reason instanceof Error ? answer.reason.message : String(answer.reason)}`);
  }
  const merged = ctx.mode === 'same_hero' ? lists.flat() : (mergeCandidates(lists) as (FoundCandidate & { period: string })[]);
  return { candidates: merged, quotaHit: lists.length === 0 && quota > 0, byAgents: true };
}

/** How many names of recent heroes the search agents are told. The best known: those are the ones an agent would bring. */
const RECENT_NAMES = 40;

/** People the niche wrote about within the repeat window: the filter would refuse them, so they are not searched for. */
async function recentHeroes(ctx: ThreadContext): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `select h.name from heroes h
      where h.fame_score >= $3
        and exists (select 1 from x_posts p where p.hero_id = h.id and p.niche_id = $1 and p.posted_at > now() - make_interval(days => $2::int))
      order by h.fame_score desc, h.id limit ${RECENT_NAMES}`,
    [ctx.nicheId, ctx.repeatWindowDays, ctx.minFame],
  );
  return rows.map((r) => r.name);
}

/** One search round followed by the filters. Stores every candidate with the verdict and its reason. */
export async function runSearchRound(ctx: ThreadContext): Promise<RoundResult> {
  const known = await pool.query<{ name: string; round: number; ok: boolean }>(`select name, round, bool_or(status = 'accepted') as ok from candidates where thread_id = $1 group by name, round`, [ctx.id]);
  const exclude = [...(ctx.heroName ? [ctx.heroName] : []), ...known.rows.map((r) => r.name)];

  const foundBefore = Array.from({ length: ctx.round - 1 }, (_, i) => known.rows.filter((r) => r.round === i + 1).length);
  const plot = plotForRound(ctx.plot, foundBefore);
  const recent = await recentHeroes(ctx);
  const before = known.rows.filter((r) => r.ok).length;
  // Our own search has just been through this very pattern and found next to nobody: it would read the same pages again.
  const last = ctx.round >= THREAD_MAX_ROUNDS;
  const usedUp = last && before < TOO_FEW && foundBefore.at(-1)! < TOO_FEW && plotForRound(ctx.plot, foundBefore.slice(0, -1)).plot === plot.plot;
  const searched = usedUp ? [] : [plot.plot];
  let { candidates, quotaHit, byAgents } = usedUp ? { candidates: [], quotaHit: false, byAgents: false } : await searchRound(ctx, plot, exclude, recent, false);
  if (last && !byAgents && !quotaHit && before + candidates.length < TOO_FEW) {
    // The agents read other pages than we do: they take the pattern of the round before, not the vaguest one.
    const closer = plotForRound(ctx.plot, foundBefore.slice(0, -1));
    const more = await searchRound(ctx, closer, [...exclude, ...candidates.map((c) => c.name)], recent, true);
    candidates = [...candidates, ...more.candidates];
    quotaHit = more.quotaHit && candidates.length === 0;
    searched.push(closer.plot);
  }
  let accepted = 0;

  const identities = await whoIsWho(candidates);
  for (const [i, candidate] of candidates.entries()) {
    // The search is the expensive part and is already paid for: one candidate that cannot be
    // stored must not throw the whole round away.
    try {
      if (await storeCandidate(ctx, candidate, identities[i]!)) accepted++;
    } catch (err) {
      console.error(`[thread ${ctx.id}] герой «${candidate.name}» не сохранён: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!quotaHit) {
    await pool.query('update threads set searched = searched || $2::text[] where id = $1', [ctx.id, searched]);
    console.log(`${new Date().toISOString()} [нить ${ctx.id}] раунд ${ctx.round}, искали «${searched.join('», «')}» (ширина ${plot.level + 1}, проверок ${plot.mustHave.length}): найдено героев ${candidates.length}, годных ${accepted}`);
  }
  return { found: candidates.length, accepted, quotaHit };
}

/** Checks one found hero against the filters and stores it with the verdict. Returns true if accepted. */
async function storeCandidate(ctx: ThreadContext, candidate: FoundCandidate & { period: string }, identity: Identity): Promise<boolean> {
  {
    const hero = await heroFor(candidate.name, identity);
    const lastPost = await pool.query<{ last: Date | null }>(
      `select max(posted_at) as last from x_posts
        where hero_id in (select id from heroes where id = $1 or name_norm = $4) and niche_id = $2 and ($3::text is null or id <> $3)`,
      [hero.id, ctx.nicheId, ctx.sourcePostId, normalizeName(candidate.name)], // Posts are tied to people by the name alone.
    );

    const verdict = screenCandidate(
      {
        yearPublic: candidate.yearPublic,
        story: candidate.story,
        birthYear: hero.birthYear,
        involvesMinor: candidate.involvesMinor,
        sourceCount: candidate.sources.length,
        // Other stories of the same hero are the point of "same hero" mode: the repeat rule does not apply.
        lastNichePostAt: ctx.mode === 'same_hero' ? null : (lastPost.rows[0]?.last?.toISOString() ?? null),
      },
      { minYear: ctx.minStoryYear, repeatWindowDays: ctx.repeatWindowDays, minSources: 2 },
    );
    let status: 'accepted' | 'rejected' | 'manual' = verdict.verdict === 'accept' ? 'accepted' : verdict.verdict === 'manual' ? 'manual' : 'rejected';
    let reason: string | null = verdict.reason;
    if (status === 'accepted' && !hero.checked) {
      // Wikidata did not answer: neither the age nor the fame is known. That is not "little known".
      status = 'manual';
      reason = 'facts_unknown';
    } else if (status !== 'rejected' && hero.checked && hero.fame < ctx.minFame) {
      // Also before a question to the operator about the year: an unknown person would not be taken anyway.
      status = 'rejected';
      reason = 'low_fame';
    }

    const inserted = await pool.query<{ id: number }>(
      `insert into candidates (thread_id, hero_id, name, story, year_public, counterpart, round, period, status, reject_reason, fame_score, involves_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning id`,
      [ctx.id, hero.id, candidate.name, candidate.story, candidate.yearPublic, candidate.counterpart, ctx.round, candidate.period, status, reason, hero.checked ? hero.fame : null, candidate.involvesMinor],
    );
    for (const source of candidate.sources) {
      await pool.query('insert into candidate_sources (candidate_id, url, title) values ($1, $2, $3)', [
        inserted.rows[0]!.id,
        source.url,
        source.title,
      ]);
    }
    return status === 'accepted';
  }
}

const AGE_ONLY = { minYear: 0, repeatWindowDays: 0, minSources: 0 };

type Waiting = { id: number; name: string; story: string; year_public: number | null; involves_minor: boolean; min_fame: number };

/**
 * Finds out who the heroes of stored candidates are and makes the two checks that depend on it: age and fame.
 * Returns the reason to turn the candidate down, null when there is none, undefined when Wikidata did not answer.
 */
async function checkPeople(list: Waiting[]): Promise<(string | null | undefined)[]> {
  const identities = await whoIsWho(list.map((c) => ({ name: c.name, story: c.story, yearPublic: c.year_public })));
  const out: (string | null | undefined)[] = [];
  for (const [i, c] of list.entries()) {
    const hero = await heroFor(c.name, identities[i]!);
    if (!hero.checked) {
      out.push(undefined);
      continue;
    }
    await pool.query('update candidates set hero_id = $2, fame_score = $3 where id = $1', [c.id, hero.id, hero.fame]);
    const age = screenCandidate({ yearPublic: c.year_public, birthYear: hero.birthYear, involvesMinor: c.involves_minor, sourceCount: 2, lastNichePostAt: null }, AGE_ONLY);
    out.push(age.reason === 'minor' ? 'minor' : hero.fame < c.min_fame ? 'low_fame' : null);
  }
  return out;
}

const WAITING = `select c.id, c.name, c.story, c.year_public, c.involves_minor, n.min_fame
                   from candidates c join threads t on t.id = c.thread_id join niches n on n.id = t.niche_id`;

/** At most this many per tick: the first ones show whether Wikidata answers again. */
const SETTLE_PER_TICK = 6;

/** After a pass that left somebody unsettled: every pass asks a model, so it is not repeated every minute. */
const SETTLE_REST_MS = 10 * 60_000;
let settleAfter = 0;

/** Heroes set aside because Wikidata did not answer at that moment are checked as soon as it does. */
export async function settleUnknown(): Promise<{ accepted: number; rejected: number }> {
  if (Date.now() < settleAfter) return { accepted: 0, rejected: 0 };
  const { rows } = await pool.query<Waiting>(`${WAITING} where c.status = 'manual' and c.reject_reason = 'facts_unknown' order by c.id limit $1`, [SETTLE_PER_TICK]);
  const result = { accepted: 0, rejected: 0 };
  if (rows.length === 0) return result;
  const reasons = await checkPeople(rows);
  for (const [i, c] of rows.entries()) {
    const reason = reasons[i];
    if (reason === undefined) {
      settleAfter = Date.now() + SETTLE_REST_MS;
      continue;
    }
    const { rowCount } = await pool.query(`update candidates set status = $2, reject_reason = $3 where id = $1 and status = 'manual'`, [c.id, reason ? 'rejected' : 'accepted', reason]);
    if (rowCount) result[reason ? 'rejected' : 'accepted']++;
    if (rowCount && !reason) {
      // The thread had given up with nobody found: it has a hero now, so it goes on to the clips.
      await pool.query(
        `update threads set status = 'clipping', search_outcome = 'partial', error = null, finished_at = null, deadline_at = now() + interval '20 minutes'
          where status = 'failed' and stopped_at is null and id = (select thread_id from candidates where id = $1)`,
        [c.id],
      );
    }
  }
  return result;
}

/** The same for one candidate, at the operator's request. */
export async function checkPerson(candidateId: number): Promise<string | null | undefined> {
  const { rows } = await pool.query<Waiting>(`${WAITING} where c.id = $1`, [candidateId]);
  return rows[0] ? (await checkPeople(rows))[0] : undefined;
}
