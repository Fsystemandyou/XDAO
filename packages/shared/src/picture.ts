/**
 * What works on an account, over all its posts together: posts with a trait against those without it. Each post is
 * first held against its neighbours in time, or the growth of the account itself would look like the merit of
 * whatever was posted lately. With a few dozen posts half of such differences are luck, so each is tested, and one
 * that luck explains as well is called what it is.
 */
import { textTraits } from './analysis';
import { median, RIPE_HOURS, USUAL_NEEDS } from './ours';

const HOUR_MS = 3_600_000;

export interface PicturePost {
  postId: string;
  text: string;
  postedAt: string;
  views: number | null;
  media: 'image' | 'video' | null;
  videoS: number | null;
  topic: string | null;
  /** The style the panel wrote it in; null when the text is not from the panel. */
  style: string | null;
}

export interface JudgedPost extends PicturePost {
  views: number;
  /** Views against the middle of the posts that went out around it. */
  times: number;
}

export type TraitKind = 'topic' | 'media' | 'video' | 'opening' | 'length' | 'hour' | 'style';

/** up, down: hardly luck. maybe: may be luck. same: no difference. few: too few posts to say. */
export type TraitMark = 'up' | 'down' | 'maybe-up' | 'maybe-down' | 'same' | 'few';

export interface Trait {
  by: TraitKind;
  name: string;
  posts: number;
  /** The middle of their views. */
  views: number;
  times: number;
  mark: TraitMark;
  best: { postId: string; times: number };
}

export interface Picture {
  /** Posts older than two days, with views: what all of it is counted over. */
  posts: number;
  traits: Trait[];
}

/** So many posts make a picture worth believing; from `PICTURE_FROM` on it is shown with a warning. */
export const PICTURE_SOLID = 30;
export const PICTURE_FROM = 10;

/** So many on each side; towards the ends of the row fewer, but the same number before and after. */
const SIDE_MOST = 10;
const SIDE_LEAST = 3;

/** Posts that had their two days, each against the middle of its neighbours in time. */
export function judge(posts: PicturePost[], now: Date): JudgedPost[] {
  const ripe = posts
    .filter((p): p is PicturePost & { views: number } => p.views !== null && now.getTime() - Date.parse(p.postedAt) >= RIPE_HOURS * HOUR_MS)
    .sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  return ripe.flatMap((p, i) => {
    // A window leaning to one side would hold the newest posts of a growing account against older, smaller ones.
    const side = Math.max(SIDE_LEAST, Math.min(SIDE_MOST, i, ripe.length - 1 - i));
    const from = Math.max(0, Math.min(i - side, ripe.length - 2 * side - 1));
    const near = ripe.slice(from, from + 2 * side + 1).filter((o) => o !== p);
    const usual = near.length >= USUAL_NEEDS ? median(near.map((o) => o.views)) : null;
    return usual ? [{ ...p, times: p.views / usual }] : [];
  });
}

/** How far two groups are apart, in standard deviations of pure luck (Mann-Whitney). Above nought: the first is higher. */
export function apart(a: number[], b: number[]): number {
  const all = [...a.map((v) => ({ v, mine: true })), ...b.map((v) => ({ v, mine: false }))].sort((x, y) => x.v - y.v);
  const n = all.length;
  let ranks = 0;
  let ties = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j < n && all[j]!.v === all[i]!.v) j++;
    ranks += all.slice(i, j).filter((x) => x.mine).length * ((i + j + 1) / 2);
    ties += (j - i) ** 3 - (j - i);
    i = j;
  }
  const spread = Math.sqrt(((a.length * b.length) / 12) * (n + 1 - ties / (n * (n - 1) || 1)));
  return spread > 0 ? (ranks - (a.length * (a.length + 1)) / 2 - (a.length * b.length) / 2) / spread : 0;
}

/** Fewer posts than this on either side say nothing. */
const SIDE_NEEDS = 4;
const SURE_NEEDS = 8;
/** Some twenty traits are tried at once: at the customary 2 one of them would pass by luck alone. */
const SURE_APART = 2.6;
const MAYBE_APART = 1.3;

export function markOf(a: number[], b: number[]): TraitMark {
  if (a.length < SIDE_NEEDS || b.length < SIDE_NEEDS) return 'few';
  const ratio = median(a)! / (median(b)! || 1);
  const z = apart(a, b);
  const up = ratio >= 1.25 && z > 0;
  const down = ratio <= 0.8 && z < 0;
  if (!up && !down) return 'same';
  if (Math.abs(z) >= SURE_APART && a.length >= SURE_NEEDS && b.length >= SURE_NEEDS) return up ? 'up' : 'down';
  return Math.abs(z) < MAYBE_APART ? 'same' : up ? 'maybe-up' : 'maybe-down';
}

const two = (n: number) => String(n).padStart(2, '0');

/** What a post has, trait by trait. A trait the post cannot have (the length of a video it has not) is left out. */
function traitsOf(p: JudgedPost, hourOf: (iso: string) => number): { by: TraitKind; name: string }[] {
  const t = textTraits(p.text);
  const out: { by: TraitKind; name: string }[] = [
    { by: 'media', name: p.media === 'video' ? 'с видео' : p.media === 'image' ? 'с картинкой' : 'только текст' },
    { by: 'style', name: p.style ?? 'текст не из панели' },
  ];
  if (p.topic) out.push({ by: 'topic', name: p.topic });
  if (p.media === 'video' && p.videoS) out.push({ by: 'video', name: p.videoS < 30 ? 'до 30 секунд' : p.videoS < 60 ? '30–60 секунд' : p.videoS <= 140 ? '1–2:20 минуты' : 'длиннее 2:20' });
  if (t.chars > 0) {
    out.push({ by: 'opening', name: t.numberFirst ? 'с числом' : 'без числа' });
    out.push({ by: 'opening', name: t.firstChars <= 90 ? 'короткая, до 90 знаков' : 'длинная, больше 90 знаков' });
    out.push({ by: 'opening', name: /\?/.test(t.first) ? 'вопрос' : /^["“«]/.test(t.first) ? 'цитата' : 'обычная фраза' });
    out.push({ by: 'length', name: t.chars <= 280 ? 'до 280 знаков' : t.chars <= 900 ? '281–900 знаков' : 'длиннее 900 знаков' });
  }
  const from = Math.floor(hourOf(p.postedAt) / 6) * 6;
  out.push({ by: 'hour', name: `${two(from)}:00–${two((from + 6) % 24)}:00` });
  return out;
}

const ORDER: TraitKind[] = ['topic', 'media', 'video', 'opening', 'length', 'hour', 'style'];

export function buildPicture(judged: JudgedPost[], timeZone: string): Picture {
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone });
  const hourOf = (iso: string) => Number(clock.format(new Date(iso)));
  const groups = new Map<string, { by: TraitKind; name: string; of: JudgedPost[] }>();
  const having = new Map<TraitKind, Set<JudgedPost>>();
  for (const p of judged) {
    for (const t of traitsOf(p, hourOf)) {
      const key = `${t.by}:${t.name}`;
      const group = groups.get(key) ?? { ...t, of: [] };
      group.of.push(p);
      groups.set(key, group);
      having.set(t.by, (having.get(t.by) ?? new Set()).add(p));
    }
  }
  const traits = [...groups.values()].flatMap((g): Trait[] => {
    const mine = new Set(g.of);
    // Against those of the same kind: a short video against longer videos, not against pictures.
    const rest = [...having.get(g.by)!].filter((p) => !mine.has(p));
    // Everything the account posts has it: there is nothing to compare with.
    if (rest.length === 0) return [];
    const top = g.of.reduce((a, b) => (b.times > a.times ? b : a));
    return [
      {
        by: g.by,
        name: g.name,
        posts: g.of.length,
        views: Math.round(median(g.of.map((p) => p.views))!),
        times: Math.round(median(g.of.map((p) => p.times))! * 100) / 100,
        mark: markOf(g.of.map((p) => p.times), rest.map((p) => p.times)),
        best: { postId: top.postId, times: Math.round(top.times * 100) / 100 },
      },
    ];
  });
  return { posts: judged.length, traits: traits.sort((a, b) => ORDER.indexOf(a.by) - ORDER.indexOf(b.by) || b.times - a.times) };
}
