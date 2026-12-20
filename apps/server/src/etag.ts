/**
 * The panel asks for its lists every few seconds, and most of the time nothing has changed in them. Every
 * answer gets a mark made from its text; a browser that still holds the answer with that mark is told
 * "the same" in one line instead of being sent hundreds of kilobytes again.
 */
import { createHash } from 'node:crypto';

export const answerTag = (body: string): string => `"${createHash('sha1').update(body).digest('base64url')}"`;

/** A proxy that compresses marks the tag as its own ("W/", "-gzip"): the answer behind it is still the same. */
const bare = (tag: string): string => tag.trim().replace(/^W\//, '').replace(/-(gzip|zstd|br)"$/, '"');

/** Whether the browser already holds this very answer. `asked` is its If-None-Match header. */
export function holdsAnswer(asked: string | string[] | undefined, tag: string): boolean {
  if (!asked) return false;
  return (Array.isArray(asked) ? asked : asked.split(',')).some((t) => bare(t) === tag);
}
