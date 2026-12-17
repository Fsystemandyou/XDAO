/** Takes the readable text out of a web page. No browser and no library: news pages keep their text in paragraphs. */

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', pound: '£', euro: '€', eacute: 'é' };

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
  });
}

const plain = (html: string) => decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** Parts of a page that are not its story. */
const ASIDE = /<(script|style|noscript|template|svg|nav|footer|aside|form|iframe|button|figure)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

export interface PageText {
  title: string;
  /** Day of publication, 2019-11-18; empty when the page does not say. */
  date: string;
  text: string;
}

/** The article a page keeps for search engines (JSON-LD), when it is there whole. */
function articleBody(html: string): string {
  let best = '';
  for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const todo: unknown[] = [JSON.parse(json!)];
      while (todo.length > 0) {
        const next = todo.pop();
        if (Array.isArray(next)) todo.push(...next);
        else if (typeof next === 'object' && next !== null) {
          for (const [key, value] of Object.entries(next)) {
            if (key === 'articleBody' && typeof value === 'string') best = value.length > best.length ? value : best;
            else if (typeof value === 'object') todo.push(value);
          }
        }
      }
    } catch {
      // Broken markup of somebody else's page: the paragraphs remain.
    }
  }
  return best.split(/\n+/).map(plain).filter(Boolean).join('\n');
}

export function pageText(html: string): PageText {
  const title = plain(/<meta[^>]+property=["']og:title["'][^>]*content="([^"]*)"/i.exec(html)?.[1] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  const date = /(?:article:published_time["'][^>]*content=|"datePublished"\s*:\s*)["'](\d{4}-\d{2}-\d{2})/i.exec(html)?.[1] ?? '';
  const body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(ASIDE, ' ');
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const [, tag, inner] of body.matchAll(/<(h[1-3]|p|blockquote|li)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    const text = plain(inner!);
    // Menus and lists of other stories are short lines; a paragraph of a story is not.
    if (text.length < (/^li$/i.test(tag!) ? 80 : /^h/i.test(tag!) ? 15 : 30) || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  const paragraphs = parts.join('\n');
  const article = articleBody(html);
  return { title, date, text: article.length > paragraphs.length ? article : paragraphs };
}
