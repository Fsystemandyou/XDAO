import type { Snapshot } from './types';

const HOUR_MS = 3_600_000;

/** What a count in millions may be short by: a feed shows them to a tenth ("4.8M" stands for anything up to 4.9M). */
const ROUNDED_BY = 100_000;

/**
 * A count as a feed shows it once it is in the millions: "4.8M", "12.1M". Only those matter here. Below a million
 * a feed shows the count to a hundred views ("994.6K"), which is as good as exact for a pace. An exact count looks
 * like this once in a hundred thousand times.
 */
export const looksRounded = (views: number): boolean => views >= 1_000_000 && views % ROUNDED_BY === 0;

/**
 * The readings with every rounded count replaced by what it most likely was. 4 818 503, then "4.8M", then 4 819 334
 * made a flat post "grow" by ten thousand an hour (17.12.2026). No reading is thrown away for that: leaving one out
 * moves the comparison to an older one, and that made things worse than the rounding did. Instead "4.8M" is taken
 * for what it says, some number from 4 800 000 to 4 899 999, narrowed by the two things known besides: views do
 * not go down, so it is not less than anything seen before it, and not more than an exact count taken after it.
 * Of that span the end is taken that shows the least growth, so that a rounded count never adds growth of its own:
 * the top when an exact count follows (the rounded one is then what growth is counted from), the bottom when none
 * does (it may be the last count, the one growth is counted to). This is the usual order of things here: a feed
 * gives "4.8M", then the post is read by its link and gives 4 879 000. That is not 79 000 views gained.
 */
function settled<T extends { t: number; views: number }>(sorted: T[]): T[] {
  if (!sorted.some((s) => looksRounded(s.views))) return sorted;
  let seen = 0;
  return sorted.map((s, i) => {
    if (!looksRounded(s.views)) {
      // The count as it was then: the newest exact one is what the rounded ones after it are held to, also when
      // it is lower than something before it (a feed below a million shows an old number as if it were exact).
      seen = s.views;
      return s;
    }
    const atLeast = Math.max(s.views, seen);
    // A later exact count lower than what the feed showed is not a ceiling: it is a count that went wrong.
    let after: number | null = null;
    for (let j = i + 1; j < sorted.length; j++) {
      const later = sorted[j]!.views;
      if (!looksRounded(later) && later >= s.views) after = Math.min(after ?? Infinity, later);
    }
    // Not above what it says it may be, and not above what was counted exactly later. A count seen before that is
    // higher than both (a feed showing an old number) is not argued with: the later exact count is the truth.
    // With nothing exact after it, the most seen before stands in for it only while this count could be that much.
    // More than it can be means one of the two went wrong, and then it is taken as it is.
    const doubted = after === null && seen >= s.views + ROUNDED_BY;
    const views = doubted ? s.views : after === null ? atLeast : Math.min(Math.max(atLeast, s.views + ROUNDED_BY - 1), after);
    // And what was seen before is then no floor for the counts that follow either.
    seen = doubted ? views : Math.max(seen, views);
    return { ...s, views };
  });
}

/**
 * Views gained per hour.
 *
 * Compares the latest measurement with the oldest one inside the lookback
 * window. If the window holds no earlier measurement, the closest older one is
 * used instead, so a post measured rarely still gets a tempo.
 *
 * Returns null when there are fewer than two measurements or they are closer
 * together than `minSpanMinutes` (too noisy to trust).
 */
export function tempoPerHour(
  snapshots: Snapshot[],
  lookbackHours = 3,
  minSpanMinutes = 10,
): number | null {
  if (snapshots.length < 2) return null;

  const sorted = snapshots
    .map((s) => ({ t: Date.parse(s.at), views: s.views }))
    .filter((s) => Number.isFinite(s.t))
    .sort((a, b) => a.t - b.t);
  if (sorted.length < 2) return null;
  const counted = settled(sorted);

  const last = counted[counted.length - 1]!;
  const earlier = counted.slice(0, -1);
  const windowStart = last.t - lookbackHours * HOUR_MS;

  const insideWindow = earlier.filter((s) => s.t >= windowStart);
  const base = insideWindow.length > 0 ? insideWindow[0]! : earlier[earlier.length - 1]!;

  const spanMs = last.t - base.t;
  if (spanMs < minSpanMinutes * 60_000) return null;

  const gained = last.views - base.views;
  // View counters can dip slightly between measurements; never report a negative tempo.
  return Math.max(0, Math.round(gained / (spanMs / HOUR_MS)));
}

/** What a post gained over the hours it was watched, a day at most. */
export interface Gain {
  views: number;
  /** The span the views were gained over, to a tenth of an hour. */
  hours: number;
}

/**
 * Views gained since the oldest measurement of the last `lookbackHours`. A post measured rarely is compared with its
 * measurement before that, and `hours` says how long ago it was. Null on the same terms as the tempo.
 */
export function gainOver(snapshots: Snapshot[], lookbackHours = 24, minSpanMinutes = 10): Gain | null {
  const sorted = settled(
    snapshots
      .map((s) => ({ t: Date.parse(s.at), views: s.views }))
      .filter((s) => Number.isFinite(s.t))
      .sort((a, b) => a.t - b.t),
  );
  const last = sorted.pop();
  if (!last || sorted.length === 0) return null;
  const base = sorted.find((s) => s.t >= last.t - lookbackHours * HOUR_MS) ?? sorted[sorted.length - 1]!;
  const spanMs = last.t - base.t;
  if (spanMs < minSpanMinutes * 60_000) return null;
  return { views: Math.max(0, last.views - base.views), hours: Math.round(spanMs / (HOUR_MS / 10)) / 10 };
}
