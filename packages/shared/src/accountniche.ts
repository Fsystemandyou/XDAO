/**
 * What an account writes about, from the topics of its posts. The posts are labelled one by one by a model; here
 * they are only counted, so an account is never called something its posts do not show.
 */

/** With fewer posts than this an account is not judged: at 20 posts a share of 60 % is still known only to within about 20 points. */
export const NICHE_MIN_POSTS = 10;
/** From here on the niche is told without reservations. */
const NICHE_SOLID = 30;
/** One topic with at least this share, and well ahead of the next one, is the account's niche. More is seldom seen: popular accounts give their main topic 20 to 50 % of the posts. */
const MAIN_SHARE = 0.5;
const MAIN_LEAD = 0.15;
/** Two topics that make up this much together, each with its own weight, are a niche of two. */
const PAIR_SHARE = 0.7;
const PAIR_EACH = 0.25;
/** Posts nothing could be said about are no niche. */
const NOTHING = 'другое';

export interface NicheMark {
  name: string;
  basis: string;
}

export interface AccountNiche {
  /** "шоу-бизнес", "спорт и шоу-бизнес", "разное"; null while too few posts are known. */
  name: string | null;
  posts: number;
  /** The topics, the commonest first, with their share of the posts. */
  topics: { name: string; posts: number; share: number }[];
}

export function accountNiche(counts: readonly { topic: string; posts: number }[]): AccountNiche {
  const posts = counts.reduce((n, c) => n + c.posts, 0);
  const topics = [...counts].sort((a, b) => b.posts - a.posts || a.topic.localeCompare(b.topic, 'ru')).map((c) => ({ name: c.topic, posts: c.posts, share: c.posts / posts }));
  if (posts < NICHE_MIN_POSTS) return { name: null, posts, topics };
  const [first, second] = topics.filter((t) => t.name !== NOTHING);
  const name =
    first && first.share >= MAIN_SHARE && first.share - (second?.share ?? 0) >= MAIN_LEAD
      ? first.name
      : first && second && second.share >= PAIR_EACH && first.share + second.share >= PAIR_SHARE
        ? `${first.name} и ${second.name}`
        : 'разное';
  return { name, posts, topics };
}

/** "шоу-бизнес 62 %, спорт 20 % из 48 постов": what the niche was judged by. It is the niche of the posts the panel has, not of all the account wrote. */
export const nicheBasis = (n: AccountNiche, count = 3): string =>
  `${n.topics.slice(0, count).map((t) => `${t.name} ${Math.round(t.share * 100)} %`).join(', ')}; постов в панели ${n.posts}${n.posts < NICHE_SOLID ? ', пока предварительно' : ''}`;

/** The niche as a card carries it, or null when it is not known. */
export const nicheMark = (n: AccountNiche | undefined): NicheMark | null => (n?.name ? { name: n.name, basis: nicheBasis(n) } : null);
