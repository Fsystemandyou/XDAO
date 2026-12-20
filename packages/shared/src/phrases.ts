/**
 * Speech as numbered phrases. The model names the first and the last one, and the times come from the subtitles:
 * it cannot make up a second, and a clip does not begin or end in the middle of a sentence.
 */
import { extractJson } from './json';
import { CLIP_MAX_S, CLIP_MIN_S, parseMoment, stretchesWith, type Moment, type Segment } from './youtube';

export interface Phrase {
  startS: number;
  endS: number;
  text: string;
}

interface Unit extends Phrase {
  /** The subtitles themselves break here: a new speaker. */
  breaks: boolean;
}

/** A silence this long between two words ends a phrase. */
const PAUSE_S = 0.4;
/** After a comma the sentence goes on, so only a real stop ends the phrase. */
const COMMA_PAUSE_S = 1;
/** Longer than this a phrase is broken at its longest pause. */
const LONG_S = 9;
/** About as long as a word is spoken; subtitles only say when it begins. */
const spoken = (word: string) => Math.min(0.75, 0.1 + 0.065 * word.length);

/** Words with their times; a segment that has none is one unit. */
function units(segments: Segment[]): Unit[] {
  const out: Unit[] = [];
  for (const [i, s] of segments.entries()) {
    const next = segments[i + 1]?.startS ?? Infinity;
    const all = s.words?.length ? s.words : [{ at: s.startS, text: s.text, whole: true as const }];
    for (const [k, w] of all.entries()) {
      const until = Math.min(all[k + 1]?.at ?? next, next);
      const end = 'whole' in w ? Math.min(Math.max(s.endS, w.at + 0.2), until) : Math.min(w.to ?? w.at + spoken(w.text), Math.max(until, w.at + 0.05));
      const text = w.text.replace(/^>>\s*/, '').trim();
      if (text) out.push({ startS: w.at, endS: end, text, breaks: /^>>/.test(w.text) });
    }
  }
  return out;
}

const join = (list: Unit[]): Phrase => ({ startS: list[0]!.startS, endS: list.at(-1)!.endS, text: list.map((u) => u.text).join(' ') });

function divide(list: Unit[]): Unit[][] {
  if (list.length < 4 || list.at(-1)!.endS - list[0]!.startS <= LONG_S) return [list];
  let at = -1;
  let longest = -Infinity;
  // Not at the very edge: a phrase of one word says nothing.
  for (let i = 2; i < list.length - 1; i++) {
    const gap = list[i]!.startS - list[i - 1]!.endS;
    if (gap > longest) [at, longest] = [i, gap];
  }
  return at < 0 ? [list] : [...divide(list.slice(0, at)), ...divide(list.slice(at))];
}

export function toPhrases(segments: Segment[]): Phrase[] {
  const groups: Unit[][] = [];
  let now: Unit[] = [];
  for (const u of units(segments)) {
    const last = now.at(-1);
    if (last && (u.breaks || u.startS - last.endS >= (last.text.endsWith(',') ? COMMA_PAUSE_S : PAUSE_S) || /[.?!…]["')\]]?$/.test(last.text))) {
      groups.push(now);
      now = [];
    }
    now.push(u);
  }
  if (now.length > 0) groups.push(now);
  return groups.flatMap(divide).map(join);
}

/** The phrases as text for a model, "[12|75] words": the number and the second. Long talks are shortened as in transcriptText. */
export function phraseText(phrases: Phrase[], maxChars = 60_000, later: { names: string[]; moreChars: number } | null = null): { text: string; truncated: boolean; gaps?: true } {
  const lines = phrases.map((p, i) => `[${i + 1}|${Math.floor(p.startS)}] ${p.text}`);
  let text = '';
  for (const [i, line] of lines.entries()) {
    if (text.length + line.length + 1 > maxChars) {
      const more = later ? stretchesWith(lines.slice(i), later.names, later.moreChars, 10) : '';
      return more ? { text: `${text}\n${more}`, truncated: true, gaps: true } : { text, truncated: true };
    }
    text += (text ? '\n' : '') + line;
  }
  return { text, truncated: false };
}

/** A little air before the first word and after the last one, never into the neighbour's words. */
const BEFORE_S = 0.15;
const AFTER_S = 0.35;
const cents = (s: number) => Math.round(s * 100) / 100;

/** The model's answer with "first" and "last" (numbers of phrases) as a stretch of time. Null when there is none. */
export function phraseMoment(answer: unknown, phrases: Phrase[]): Moment | null {
  const row = (typeof answer === 'string' ? extractJson(answer) : answer) as { first?: unknown; last?: unknown } | null | undefined;
  if (typeof row !== 'object' || row === null) return null;
  let first = Number(row.first ?? NaN) - 1;
  let last = Number(row.last ?? NaN) - 1;
  if (!Number.isInteger(first) || !Number.isInteger(last) || !phrases[first] || !phrases[last] || last < first) return null;
  const begin = () => cents(Math.max(phrases[first]!.startS - BEFORE_S, Math.min(phrases[first - 1]?.endS ?? 0, phrases[first]!.startS), 0));
  let startS = begin();
  // Too long for a post: it ends with the last phrase that fits, not in the middle of one.
  while (last > first && phrases[last]!.endS - startS > CLIP_MAX_S) last--;
  // One strong sentence may be shorter than a clip can be: what is said next goes with it.
  while (phrases[last + 1] && phrases[last]!.endS + AFTER_S - startS < CLIP_MIN_S) last++;
  // Nothing is said after it: then what was said before.
  while (phrases[first - 1] && phrases[last]!.endS + AFTER_S - startS < CLIP_MIN_S) {
    first--;
    startS = begin();
  }
  const endS = cents(Math.min(phrases[last]!.endS + AFTER_S, Math.max(phrases[last]!.endS, (phrases[last + 1]?.startS ?? Infinity) - 0.05), startS + CLIP_MAX_S));
  return parseMoment({ ...row, start_s: startS, end_s: endS }, 0, true);
}
