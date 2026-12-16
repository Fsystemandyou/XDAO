/** Ready text of a post about one hero, written in the manner of the post that took off. */
import { extractJson } from './json';

/** Length of a post from an ordinary X account. */
export const POST_MAX_CHARS = 280;

/** True when a text is mostly in Russian letters. */
export function isRussian(text: string): boolean {
  const russian = (text.match(/[а-яё]/gi) ?? []).length;
  const latin = (text.match(/[a-z]/gi) ?? []).length;
  return russian > latin;
}

/** The story is a note in Russian, so a model may slip into Russian: the post must be in the sample's language. */
export function languageFits(post: string, sample: string | null): boolean {
  return isRussian(post) === isRussian(sample ?? '');
}

export function postTextSchema(): Record<string, unknown> {
  return { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
}

/**
 * Checks the model's answer. A text that is too long is cut at the last full
 * sentence that fits; when not even one sentence fits, or cutting is not allowed, the answer is refused.
 */
export function parsePostText(answer: unknown, maxChars: number, { cut: mayCut = true } = {}): string | null {
  let data = answer;
  if (typeof data === 'string') data = extractJson(data);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).text;
  if (typeof raw !== 'string') return null;

  let text = raw.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  // A quote that is a paragraph of its own ends with a full stop, not with the comma it had before "he said".
  text = text.replace(/^(["“][^"“”\n]*),(["”])$/gm, '$1.$2');
  if ([...text].length <= maxChars) return text.length > 0 ? text : null;

  if (!mayCut) return null;
  const head = [...text].slice(0, maxChars).join('');
  const cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('.\n'), head.lastIndexOf('!\n'), head.lastIndexOf('?\n'));
  if (cut < maxChars / 3) return null;
  text = head.slice(0, cut + 1).trim();
  return text.length > 0 ? text : null;
}

/** File name for a download: latin letters, digits and dashes only. */
export function fileSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'clip';
}
