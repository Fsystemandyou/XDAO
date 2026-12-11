import type { Snapshot } from './types';

const HOUR_MS = 3_600_000;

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

  const last = sorted[sorted.length - 1]!;
  const earlier = sorted.slice(0, -1);
  const windowStart = last.t - lookbackHours * HOUR_MS;

  const insideWindow = earlier.filter((s) => s.t >= windowStart);
  const base = insideWindow.length > 0 ? insideWindow[0]! : earlier[earlier.length - 1]!;

  const spanMs = last.t - base.t;
  if (spanMs < minSpanMinutes * 60_000) return null;

  const gained = last.views - base.views;
  // View counters can dip slightly between measurements; never report a negative tempo.
  return Math.max(0, Math.round(gained / (spanMs / HOUR_MS)));
}
