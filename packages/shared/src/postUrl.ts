export interface ParsedPostUrl {
  handle: string;
  postId: string;
  /** Canonical link on x.com. */
  url: string;
}

const POST_URL =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:[/?#].*)?$/;

/** Reads the author handle and post id from an X post link. Returns null for anything else. */
export function parsePostUrl(input: string): ParsedPostUrl | null {
  const match = POST_URL.exec(input.trim());
  if (!match) return null;
  const handle = match[1]!;
  const postId = match[2]!;
  return { handle, postId, url: `https://x.com/${handle}/status/${postId}` };
}

/** Splits pasted text into lines and sorts them into valid post links and everything else. */
export function parsePostUrls(text: string): { valid: ParsedPostUrl[]; invalid: string[] } {
  const valid: ParsedPostUrl[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = parsePostUrl(trimmed);
    if (!parsed) {
      invalid.push(trimmed);
    } else if (!seen.has(parsed.postId)) {
      seen.add(parsed.postId);
      valid.push(parsed);
    }
  }
  return { valid, invalid };
}

/** The last moment a JavaScript Date can hold. */
const LAST_DATE_MS = 8.64e15;

/** First millisecond of X's own clock: post ids count time from here. */
const X_EPOCH_MS = 1288834974657n;

/**
 * Moment of posting, read from the post id: X keeps milliseconds since 4 November 2010
 * in the bits above the lowest 22. Null for ids from before that scheme or not numeric.
 */
export function postTimeFromId(id: string): number | null {
  if (!/^\d{15,25}$/.test(id)) return null;
  const ms = Number((BigInt(id) >> 22n) + X_EPOCH_MS);
  // Beyond this a Date cannot hold the moment, and turning it into text throws.
  return Number.isSafeInteger(ms) && ms <= LAST_DATE_MS ? ms : null;
}
