/** 2_600_000 -> "2.6M", 970_000 -> "970k", 716 -> "716". */
export function compactNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) {
    const k = Math.round(n / 1_000);
    // 999_600 rounds to 1000k: show it as a million instead.
    return Math.abs(k) >= 1_000 ? `${(k / 1_000).toFixed(1)}M` : `${k}k`;
  }
  return String(Math.round(n));
}

/** Whole hours between `iso` and `now`, never negative. */
export function hoursAgo(iso: string, now: Date = new Date()): number {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / 3_600_000));
}

/** "27 ч", and after three days "4 д": hours stop saying anything. */
export const ageLabel = (hours: number): string => (hours >= 72 ? `${Math.floor(hours / 24)} д` : `${hours} ч`);

/** "27 ч назад", "меньше часа назад". */
export function agoLabel(iso: string, now: Date = new Date()): string {
  const h = hoursAgo(iso, now);
  return h < 1 ? 'меньше часа назад' : `${h} ч назад`;
}

/** The form of a Russian noun that goes after the number: 1 пост, 2 поста, 5 постов. */
export function countWord(n: number, [one, few, many]: [string, string, string]): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 14) return many;
  const last = n % 10;
  return last === 1 ? one : last >= 2 && last <= 4 ? few : many;
}
