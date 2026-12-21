/**
 * Everything drawn on a finished video is in English: the title, the hook and the subtitles. The operator may type
 * the settings in any language; before the video is made, whatever is not English is translated, for the picture only.
 */
import { HOOK_MAX, type HookText } from './videohook';
import type { Segment } from './youtube';

/** A letter of another script than Latin: Cyrillic, Arabic, Chinese and so on. */
const FOREIGN = /(?=\p{L})\P{Script=Latin}/u;
export const notEnglish = (text: string): boolean => FOREIGN.test(text);

/** What a video shows in words. `labels`: the names over the targets of a hook. */
export interface OnVideo { title: string; hook: HookText | null; labels: string[]; segments: Segment[] }

interface Slot { text: string; max: number; upper: boolean; put: (v: OnVideo, text: string) => void }

function slotsOf(v: OnVideo, spoken: string | null): Slot[] {
  const slots: Slot[] = [];
  const add = (text: string, max: number, upper: boolean, put: Slot['put']) => {
    if (text.trim() && notEnglish(text)) slots.push({ text, max, upper, put });
  };
  add(v.title, 120, false, (o, t) => (o.title = t));
  const h = v.hook;
  if (h) {
    add(h.title, HOOK_MAX.title, true, (o, t) => (o.hook!.title = t));
    add(h.badge, HOOK_MAX.badge, true, (o, t) => (o.hook!.badge = t));
    add(h.status, HOOK_MAX.status, true, (o, t) => (o.hook!.status = t));
    h.tags.forEach((tag, i) => add(tag, HOOK_MAX.tag, true, (o, t) => (o.hook!.tags[i] = t)));
    h.rows.forEach((row, i) => {
      add(row.key, HOOK_MAX.key, true, (o, t) => (o.hook!.rows[i]!.key = t));
      add(row.value, HOOK_MAX.value, true, (o, t) => (o.hook!.rows[i]!.value = t));
    });
    add(h.words, HOOK_MAX.words, true, (o, t) => (o.hook!.words = t));
  }
  v.labels.forEach((label, i) => add(label, 14, true, (o, t) => (o.labels[i] = t)));
  // Speech in another language is translated whole, Latin letters or not; English speech stays as it was heard.
  const foreignSpeech = spoken !== null && spoken !== '' && spoken !== 'en' && spoken !== 'auto';
  v.segments.forEach((s, i) => {
    if (!s.text.trim() || !(foreignSpeech || notEnglish(s.text))) return;
    slots.push({ text: s.text, max: Math.max(40, s.text.length * 2), upper: false, put: (o, t) => (o.segments[i] = { startS: s.startS, endS: s.endS, text: t }) });
  });
  return slots;
}

export interface EnglishAsk { prompt: string; schema: Record<string, unknown>; count: number }

/** The question for the model, or null when everything is English already. */
export function englishAsk(v: OnVideo, spoken: string | null): EnglishAsk | null {
  const slots = slotsOf(v, spoken);
  if (slots.length === 0) return null;
  const lines = slots.map((s, i) => ({ i, text: s.text, max: s.max, upper: s.upper }));
  return {
    count: slots.length,
    schema: { type: 'object', properties: { lines: { type: 'array', items: { type: 'string' } } }, required: ['lines'] },
    prompt: `Translate the text shown on a short video into English. Each line is translated on its own and keeps its place: answer with exactly ${slots.length} lines, in the same order.
- Natural, short English, the way a viewer reads it at a glance. Keep the meaning, names and numbers. Do not add anything, do not explain.
- "max": the most characters the translation may have. "upper": write it in upper case, in the voice of a device.
- Lines of speech are subtitles: translate what is said, plainly.
- A line already in English stays as it is.

Lines:
${JSON.stringify(lines)}`,
  };
}

/** The same video words with the translations put in; or why the answer cannot be used. */
export function englishApply(v: OnVideo, spoken: string | null, answer: string): OnVideo | string {
  const slots = slotsOf(v, spoken);
  let lines: unknown;
  try {
    lines = (JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as { lines?: unknown }).lines;
  } catch {
    return 'Перевод на английский пришёл не в том виде.';
  }
  if (!Array.isArray(lines) || lines.length !== slots.length) return 'Перевод на английский пришёл не полностью.';
  const out: OnVideo = {
    title: v.title,
    hook: v.hook && { ...v.hook, tags: [...v.hook.tags], rows: v.hook.rows.map((r) => ({ ...r })) },
    labels: [...v.labels],
    segments: [...v.segments],
  };
  for (const [i, slot] of slots.entries()) {
    const raw = lines[i];
    if (typeof raw !== 'string' || !raw.trim()) return 'В переводе на английский пустая строка.';
    let text = raw.trim().replace(/\s+/g, ' ');
    if (slot.upper) text = text.toUpperCase();
    if (notEnglish(text)) return 'Перевод на английский вернулся не на английском.';
    if (text.length > slot.max) text = text.slice(0, slot.max).trim();
    slot.put(out, text);
  }
  return out;
}
