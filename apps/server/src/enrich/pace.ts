/** How long to wait before asking Wikimedia again, kept apart from the network so it can be tested. */

/** Wikimedia answers 429 when asked too often, and 503 when it is busy. Both mean "later", not "no". */
export const isBusy = (status: number) => status === 429 || status === 503;

const WAITS_MS = [5_000, 15_000, 30_000];
/** A thread waits for this answer, so a very long pause is not waited out: the lookup fails instead. */
const LONGEST_MS = 60_000;

/** The pause before try number `attempt` + 1, or null to give up. The server's own Retry-After comes first. */
export function retryDelayMs(attempt: number, retryAfter: string | null, now: number = Date.now()): number | null {
  const own = WAITS_MS[attempt - 1];
  if (own === undefined) return null;
  if (!retryAfter?.trim()) return own;
  const asked = /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now;
  if (!Number.isFinite(asked)) return own;
  return asked > LONGEST_MS ? null : Math.max(asked, 1_000);
}
