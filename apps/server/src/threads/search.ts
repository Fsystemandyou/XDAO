/**
 * Steps 3 and 4 of a thread: a swarm of search agents (one per period) finds
 * candidates, then plain code decides which of them may go on.
 */
import {
  buildSearchPrompt,
  mergeCandidates,
  normalizeName,
  parseCandidates,
  screenCandidate,
  searchJsonSchema,
  searchPeriods,
  type FoundCandidate,
  type PlotAnalysis,
  type ThreadMode,
} from '@xdao/shared';
import { pool } from '../db';
import { enrichHero } from '../enrich/wikidata';
import { generateSearchJson, QuotaError } from '../llm';

const PER_AGENT = 6;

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

/** Runs one agent per period at the same time and joins what they found. */
async function searchRound(ctx: ThreadContext, exclude: string[]): Promise<{ candidates: (FoundCandidate & { period: string })[]; quotaHit: boolean }> {
  const periods = searchPeriods(new Date(), ctx.minStoryYear);
  const answers = await Promise.allSettled(
    periods.map(async (period) => {
      const { text } = await generateSearchJson(
        buildSearchPrompt({ plot: ctx.plot, period, mode: ctx.mode, heroName: ctx.heroName, exclude, max: PER_AGENT }),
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
  return { candidates: merged, quotaHit: lists.length === 0 && quota > 0 };
}

/** Finds or creates the hero row for a name and makes sure Wikidata was asked about it. */
async function heroFor(name: string): Promise<{ id: number; birthYear: number | null; fame: number }> {
  const norm = normalizeName(name);
  // The row is taken from the two parts themselves: a row inserted in a statement is not yet
  // visible to a read of the table in that same statement, so reading "heroes" again here
  // would find nothing for a new hero.
  const found = await pool.query<{ id: number; enriched: boolean }>(
    `with existing as (
       select id, (enriched_at is not null) as enriched from heroes where name_norm = $2 order by id limit 1
     ), created as (
       insert into heroes (name, name_norm) select $1, $2 where not exists (select 1 from existing)
       returning id, false as enriched
     )
     select id, enriched from existing
     union all
     select id, enriched from created
     limit 1`,
    [name, norm],
  );
  const hero = found.rows[0];
  if (!hero) throw new Error(`не удалось завести героя «${name}»`);
  if (!hero.enriched) {
    // A failed lookup leaves the hero without facts; the fame check below then rejects, which is the safe side.
    await enrichHero({ id: hero.id, name }).catch((err) =>
      console.error(`[wikidata] ${name}: ${err instanceof Error ? err.message : String(err)}`),
    );
  }
  const facts = await pool.query<{ birth_year: number | null; fame_score: number | null }>(
    'select birth_year, fame_score from heroes where id = $1',
    [hero.id],
  );
  return { id: hero.id, birthYear: facts.rows[0]?.birth_year ?? null, fame: facts.rows[0]?.fame_score ?? 0 };
}

/** One search round followed by the filters. Stores every candidate with the verdict and its reason. */
export async function runSearchRound(ctx: ThreadContext): Promise<RoundResult> {
  const known = await pool.query<{ name: string }>('select distinct name from candidates where thread_id = $1', [ctx.id]);
  const exclude = [...(ctx.heroName ? [ctx.heroName] : []), ...known.rows.map((r) => r.name)];

  const { candidates, quotaHit } = await searchRound(ctx, exclude);
  let accepted = 0;

  for (const candidate of candidates) {
    // The search is the expensive part and is already paid for: one candidate that cannot be
    // stored must not throw the whole round away.
    try {
      if (await storeCandidate(ctx, candidate)) accepted++;
    } catch (err) {
      console.error(`[thread ${ctx.id}] герой «${candidate.name}» не сохранён: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { found: candidates.length, accepted, quotaHit };
}

/** Checks one found hero against the filters and stores it with the verdict. Returns true if accepted. */
async function storeCandidate(ctx: ThreadContext, candidate: FoundCandidate & { period: string }): Promise<boolean> {
  {
    const hero = await heroFor(candidate.name);
    const lastPost = await pool.query<{ last: Date | null }>(
      `select max(posted_at) as last from x_posts
        where hero_id = $1 and niche_id = $2 and ($3::text is null or id <> $3)`,
      [hero.id, ctx.nicheId, ctx.sourcePostId],
    );

    const verdict = screenCandidate(
      {
        yearPublic: candidate.yearPublic,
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
    if (status === 'accepted' && hero.fame < ctx.minFame) {
      status = 'rejected';
      reason = 'low_fame';
    }

    const inserted = await pool.query<{ id: number }>(
      `insert into candidates (thread_id, hero_id, name, story, year_public, counterpart, round, period, status, reject_reason, fame_score, involves_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning id`,
      [ctx.id, hero.id, candidate.name, candidate.story, candidate.yearPublic, candidate.counterpart, ctx.round, candidate.period, status, reason, hero.fame, candidate.involvesMinor],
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
