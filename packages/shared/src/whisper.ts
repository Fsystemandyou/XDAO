/** What whisper.cpp says about a file (its full JSON answer), as subtitles with the time of every word. */
import type { Segment } from './youtube';

interface Token { text?: unknown; offsets?: { from?: unknown; to?: unknown } }

/** What it writes for a sound that is not speech, and what it makes up in silence. */
const NOT_SPEECH = /^[[(*♪].*[\])*♪]$/;

export function parseWhisper(data: unknown, offsetS = 0): { language: string | null; segments: Segment[] } {
  const row = data as { result?: { language?: unknown }; transcription?: unknown } | null;
  const segments: Segment[] = [];
  for (const raw of Array.isArray(row?.transcription) ? row.transcription : []) {
    const s = raw as { offsets?: { from?: unknown; to?: unknown }; text?: unknown; tokens?: unknown };
    const text = typeof s.text === 'string' ? s.text.replace(/\s+/g, ' ').trim() : '';
    if (!text || NOT_SPEECH.test(text) || typeof s.offsets?.from !== 'number' || typeof s.offsets.to !== 'number') continue;
    const words: { at: number; to: number; text: string }[] = [];
    for (const t of (Array.isArray(s.tokens) ? s.tokens : []) as Token[]) {
      if (typeof t.text !== 'string' || /^\[_/.test(t.text) || typeof t.offsets?.from !== 'number' || typeof t.offsets.to !== 'number') continue;
      // A word is a token that begins with a space and those after it: "corner" + "back", "much" + ".".
      const last = words.at(-1);
      if (last && !t.text.startsWith(' ')) {
        last.text += t.text;
        // The time of a full stop is the silence after the word.
        if (/[\p{L}\p{N}]/u.test(t.text)) last.to = t.offsets.to / 1000 + offsetS;
      } else if (t.text.trim()) words.push({ at: t.offsets.from / 1000 + offsetS, to: t.offsets.to / 1000 + offsetS, text: t.text.trim() });
    }
    // The same line over and over is how it fills a silence or music.
    if (segments.length >= 2 && segments.slice(-2).every((p) => p.text === text)) continue;
    segments.push({ startS: s.offsets.from / 1000 + offsetS, endS: s.offsets.to / 1000 + offsetS, text, ...(words.length > 0 ? { words } : {}) });
  }
  return { language: typeof row?.result?.language === 'string' ? row.result.language : null, segments };
}
