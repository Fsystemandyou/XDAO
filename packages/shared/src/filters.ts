/**
 * Step 4 of the pipeline: rules that decide whether a found hero may go on.
 * Plain code on purpose. No model is asked whether a rule applies.
 */

export type RejectReason =
  | 'minor'
  | 'no_sources'
  | 'year_unknown'
  | 'before_min_year'
  | 'recent_repeat';

export interface CandidateFacts {
  /** Year the story became public, as reported by the search agent. */
  yearPublic: number | null;
  /** The story itself: the years named in it tell an old story when yearPublic is unknown. */
  story?: string;
  /** Hero's birth year from Wikidata, if known. */
  birthYear: number | null;
  /** True when the model flagged that the story involves someone under 18. */
  involvesMinor: boolean;
  /** Number of distinct source links supporting the story. */
  sourceCount: number;
  /** When the niche last posted about this hero (ISO), if ever. */
  lastNichePostAt: string | null;
}

export interface FilterSettings {
  /** Stories public before this year are dropped. */
  minYear: number;
  /** A hero posted in the niche within this many days is dropped. */
  repeatWindowDays: number;
  /** Stories with fewer sources are dropped: guards against invented stories. */
  minSources: number;
}

export const DEFAULT_FILTER_SETTINGS: FilterSettings = {
  minYear: 2000,
  repeatWindowDays: 30,
  minSources: 2,
};

export interface Verdict {
  /** "manual" means a person has to look: the rules could not decide. */
  verdict: 'accept' | 'reject' | 'manual';
  reason: RejectReason | null;
}

const ADULT_AGE = 18;

/**
 * With only years known, an age difference of exactly 18 may still be 17,
 * so 18 counts as "possibly a minor". Any doubt means rejection.
 */
function possiblyMinor(birthYear: number, atYear: number): boolean {
  return atYear - birthYear <= ADULT_AGE;
}

export function screenCandidate(
  facts: CandidateFacts,
  settings: FilterSettings = DEFAULT_FILTER_SETTINGS,
  now: Date = new Date(),
): Verdict {
  if (facts.involvesMinor) return { verdict: 'reject', reason: 'minor' };

  if (facts.birthYear !== null) {
    if (possiblyMinor(facts.birthYear, now.getUTCFullYear())) {
      return { verdict: 'reject', reason: 'minor' };
    }
    if (facts.yearPublic !== null && possiblyMinor(facts.birthYear, facts.yearPublic)) {
      return { verdict: 'reject', reason: 'minor' };
    }
  }

  if (facts.sourceCount < settings.minSources) {
    return { verdict: 'reject', reason: 'no_sources' };
  }

  if (facts.yearPublic === null) {
    // Used only to turn down: whether a story without a year may be taken is for a person to say.
    const years = [...(facts.story ?? '').matchAll(/(?<!\d)(?:19|20)\d\d(?!\d)/g)].map((m) => Number(m[0]));
    if (years.length > 0 && Math.max(...years) < settings.minYear) return { verdict: 'reject', reason: 'before_min_year' };
    return { verdict: 'manual', reason: 'year_unknown' };
  }

  if (facts.yearPublic < settings.minYear) {
    return { verdict: 'reject', reason: 'before_min_year' };
  }

  if (facts.lastNichePostAt !== null) {
    const last = Date.parse(facts.lastNichePostAt);
    const windowMs = settings.repeatWindowDays * 24 * 3_600_000;
    if (Number.isFinite(last) && now.getTime() - last < windowMs) {
      return { verdict: 'reject', reason: 'recent_repeat' };
    }
  }

  return { verdict: 'accept', reason: null };
}
