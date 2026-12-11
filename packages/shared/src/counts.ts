const MULTIPLIERS: [RegExp, number][] = [
  [/^(?:k|к|тыс\.?)$/i, 1_000],
  [/^(?:m|м|млн\.?)$/i, 1_000_000],
  [/^(?:b|млрд\.?)$/i, 1_000_000_000],
];

/**
 * Reads a counter as X shows it: "987", "1,234", "12.3K", "2.6M", "1,2 млн", "45 тыс.".
 * Trailing words ("Views", "просмотров") are ignored. Returns null if no number is found.
 */
export function parseCount(input: string | null | undefined): number | null {
  if (!input) return null;
  const match = /(\d[\d.,   ]*)\s*([A-Za-zА-Яа-я]+\.?)?/.exec(input.trim());
  if (!match) return null;

  let digits = match[1]!.replace(/[   ]/g, '').replace(/[.,]+$/, '');
  const suffix = match[2] ?? '';
  const multiplier = MULTIPLIERS.find(([re]) => re.test(suffix))?.[1] ?? 1;

  if (multiplier === 1) {
    // Plain number: every separator is a thousands separator.
    digits = digits.replace(/[.,]/g, '');
  } else {
    // Abbreviated number: the separator is a decimal mark ("12.3K", "1,2 млн").
    digits = digits.replace(',', '.');
  }

  const value = Number(digits);
  return Number.isFinite(value) ? Math.round(value * multiplier) : null;
}
