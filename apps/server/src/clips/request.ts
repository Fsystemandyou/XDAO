/** What the "Найти клип" and "Свой ролик" buttons ask for. */
import { z } from 'zod';

/** A second inside a video: a day at the most. Without the limit a number the database cannot hold ended in "server error". */
export const second = z.number().min(0).max(86_400).transform((s) => Math.round(s * 100) / 100);

const ownVideo = z.object({ url: z.string().min(1).max(2000), startS: second.nullable(), endS: second.nullable() });

/**
 * 'find' = look for a clip yourself, 'bad' = a link was given but it cannot be used.
 * The panel sends an empty object when it has no link: until 19.12.2026 that was read as a link left out, and
 * "Найти клип" was refused every time.
 */
export function clipRequest(body: unknown): z.infer<typeof ownVideo> | 'find' | 'bad' {
  const given = body !== null && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).length > 0 : Boolean(body);
  if (!given) return 'find';
  const own = ownVideo.safeParse(body);
  return own.success ? own.data : 'bad';
}
