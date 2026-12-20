/**
 * What the team's own published posts teach whoever writes the next one. The results are counted; the model gets the
 * openings that did best and worst beside each other and what the analyses found, and takes from them the manner only.
 */
import { textTraits, type Cause } from './analysis';
import type { JudgedPost, Trait } from './picture';

export interface LearnedPost {
  postId: string;
  times: number;
  opening: string;
}

export interface Learned {
  /** Posts the results are counted over, and how many are needed before anything is taught. */
  posts: number;
  needed: number;
  strong: LearnedPost[];
  weak: LearnedPost[];
  /** Traits of a text whose difference is hardly luck. */
  traits: Pick<Trait, 'by' | 'name' | 'posts' | 'times' | 'mark'>[];
  /** What "Анализировать" said about the texts. */
  causes: { postId: string; effect: Cause['effect']; what: string }[];
}

/** Fewer judged posts than this: the best of them is as likely a lucky one. */
export const LEARN_NEEDS = 10;
const STRONG_FROM = 1.5;
const WEAK_UNTIL = 0.6;
const OPENING_CHARS = 240;

/** The first two sentences, or what there is of them. */
function openingOf(text: string): string {
  const flat = text.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  const two = /^.*?[.!?…]["”»]?\s.*?[.!?…]["”»]?(?=\s|$)/.exec(flat)?.[0] ?? flat;
  return two.length > OPENING_CHARS ? `${two.slice(0, OPENING_CHARS).replace(/\s+\S*$/, '')}…` : two;
}

export interface ToldCause extends Cause {
  postId: string;
}

/** `causes`: from the analyses of these posts, newest first. */
export function learn(judged: JudgedPost[], traits: Trait[], causes: ToldCause[]): Learned {
  const telling = judged.filter((p) => textTraits(p.text).chars >= 40);
  const as = (p: JudgedPost): LearnedPost => ({ postId: p.postId, times: Math.round(p.times * 100) / 100, opening: openingOf(p.text) });
  const times = new Map(judged.map((p) => [p.postId, p.times]));
  const enough = judged.length >= LEARN_NEEDS;
  return {
    posts: judged.length,
    needed: LEARN_NEEDS,
    strong: enough ? telling.filter((p) => p.times >= STRONG_FROM).sort((a, b) => b.times - a.times).slice(0, 5).map(as) : [],
    weak: enough ? telling.filter((p) => p.times <= WEAK_UNTIL).sort((a, b) => a.times - b.times).slice(0, 3).map(as) : [],
    traits: enough ? traits.filter((t) => (t.by === 'opening' || t.by === 'length') && (t.mark === 'up' || t.mark === 'down')).map(({ by, name, posts, times: x, mark }) => ({ by, name, posts, times: x, mark })) : [],
    // Only what agrees with the count: what helped a post that did well, what hurt one that did badly.
    causes: enough
      ? causes
          .filter((c) => c.where === 'text' && c.sure !== 'guess' && (c.effect === 'plus' ? (times.get(c.postId) ?? 0) >= 1.3 : (times.get(c.postId) ?? 1) <= WEAK_UNTIL))
          .slice(0, 8)
          .map(({ postId, effect, what }) => ({ postId, effect, what }))
      : [],
  };
}

export const teaches = (l: Learned): boolean => l.strong.length > 0 || l.traits.length > 0 || l.causes.length > 0;

const clean = (s: string) => s.replace(/<\/?own_results>/gi, ' ').replace(/\s+/g, ' ').trim();
const x = (n: number) => `x${n.toFixed(n < 1 ? 2 : 1)}`;

/** The part of the writer's prompt about the account's own results; empty when there is nothing to teach. */
export function learnedPrompt(l: Learned | null): string {
  if (!l || !teaches(l)) return '';
  const part = (title: string, lines: string[]) => (lines.length > 0 ? `${title}\n${lines.map((s) => `- ${clean(s)}`).join('\n')}\n` : '');
  return `What our own readers have shown. The numbers are counted: views against what a post of the same account usually gets (${l.posts} posts).
<own_results>
${part('Posts that did best, how they open:', l.strong.map((p) => `${x(p.times)}: ${p.opening}`))}${part('Posts that did worst, how they open:', l.weak.map((p) => `${x(p.times)}: ${p.opening}`))}${part(
    'Traits that made a difference (notes in Russian):',
    l.traits.map((t) => `${t.by === 'opening' ? 'первая строка' : 'длина текста'} ${t.name}: ${x(t.times)} over ${t.posts} posts`),
  )}${part('What an editor noted about single posts (in Russian):', l.causes.map((c) => `${c.effect === 'plus' ? 'helped' : 'hurt'}: ${c.what}`))}</own_results>
How to use it:
- Look at what the best openings have and the worst do not (what stands first, how soon the turn comes, how concrete it is), and open this post in that way as far as this story allows. A single post may have done well by luck or by its topic: follow only what several of them share.
- The style and the length asked for stay in force; this says how to fill them.
- Take the manner only. Not a fact, name, number, quotation or phrase of these posts may appear in the new one.

`;
}
