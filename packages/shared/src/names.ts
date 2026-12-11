/**
 * Canonical form of a person's name for matching:
 * lower case, no diacritics, no punctuation, single spaces.
 * "Beyoncé  Knowles-Carter" -> "beyonce knowles carter"
 */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Exact match after normalisation. Fuzzy matching is done in Postgres with pg_trgm. */
export function sameName(a: string, b: string): boolean {
  const na = normalizeName(a);
  return na.length > 0 && na === normalizeName(b);
}

/** Up to two initials, used when a hero has no photo. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + second).toUpperCase();
}
