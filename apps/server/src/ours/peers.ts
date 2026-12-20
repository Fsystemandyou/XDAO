/**
 * Posts to compare with: similar ones of other accounts among those the collector has brought, each held against what
 * its author's posts usually get, and the account's own best and worst.
 */
import { buildPickPrompt, median, nearest, parsePicked, perThousand, pickSchema, usualViews, type AccountPost, type PeerPost } from '@xdao/shared';
import { leaveService, serviceRests } from '../collect/bylink';
import { config } from '../config';
import { pool } from '../db';
import { generateJson } from '../llm';
import { askPosts, type ProfilePost } from './profile';

/** Posts older than this say little about what works now. */
const CORPUS_DAYS = 120;
const NEAREST = 40;
const AUTHORS_ASKED = 8;
const STRONG = 4;
const WEAK = 3;
/** Under this share of its author's usual a post did badly. */
const WEAK_BELOW = 0.8;
/** From here on it did better; between the two it teaches nothing. */
const STRONG_FROM = 1.2;
const PAUSE_MS = 1000;

export type CorpusRow = { id: string; url: string; author_handle: string; text: string; posted_at: Date; media_url: string | null; media_kind: 'image' | 'video' | null; views: string; likes: string | null; reposts: string | null };

/** Other people's posts the panel has, with their last counts. Stories closed because of a minor are not learned from. */
export async function loadCorpus(nicheId: number): Promise<CorpusRow[]> {
  const { rows } = await pool.query<CorpusRow>(
    `select p.id, p.url, p.author_handle, p.text, p.posted_at, p.media_url, p.media_kind, l.views, l.likes, l.reposts
       from x_posts p
       cross join lateral (select views, likes, reposts from post_metrics m where m.post_id = p.id order by measured_at desc limit 1) l
      where p.niche_id = $1 and p.origin = 'feed' and not coalesce(p.involves_minor, false) and p.text !~ '^RT @' and length(p.text) >= 60
        and p.posted_at > now() - make_interval(days => ${CORPUS_DAYS})
        and not exists (select 1 from own_accounts a where lower(a.handle) = lower(p.author_handle) and a.removed_at is null)`,
    [nicheId],
  );
  return rows;
}

/** After so many failures one after another the rest of the authors are not asked about in this analysis. */
const FAILS_IN_A_ROW = 3;

/** An author's newest posts, asked for once a day: the middle one of them is what the author usually gets. Null: not given. */
const asked = new Map<string, { at: number; posts: ProfilePost[] }>();
async function authorPosts(handle: string): Promise<ProfilePost[] | null> {
  const key = handle.toLowerCase();
  const known = asked.get(key);
  if (known && Date.now() - known.at < 24 * 3_600_000) return known.posts;
  if (!config.postReadUrl || serviceRests()) return null;
  await new Promise((r) => setTimeout(r, PAUSE_MS));
  const got = await askPosts(handle);
  if (got.kind === 'trouble') {
    if (got.refused) leaveService(true);
    return null;
  }
  if (asked.size > 500) asked.clear();
  asked.set(key, { at: Date.now(), posts: got.posts });
  return got.posts;
}

const ownPeer = (p: AccountPost, side: PeerPost['side']): PeerPost => ({
  id: '',
  postId: p.postId,
  url: p.url,
  author: '',
  text: p.text,
  postedAt: p.postedAt,
  views: p.measures.views.now!,
  times: p.times,
  likes1k: perThousand(p.measures.likes.now, p.measures.views.now),
  reposts1k: perThousand(p.measures.reposts.now, p.measures.views.now),
  bookmarks1k: perThousand(p.measures.bookmarks.now, p.measures.views.now),
  media: p.media,
  videoS: p.videoS,
  side,
  own: true,
  sameStory: false,
  why: null,
});

/** Which side a found post stands on; null: it did as usual and teaches nothing. Its author's usual unknown, the middle of the niche stands for it. */
export function sideOf(views: number, times: number | null, middle: number, sameStory: boolean): PeerPost['side'] | null {
  if (times === null) return views >= middle ? 'strong' : 'weak';
  if (times >= WEAK_BELOW && times < STRONG_FROM && !sameStory) return null;
  return times < 1 ? 'weak' : 'strong';
}

/** Who of the found stands where: by how far a post outdid its author's usual. Numbered P1, P2… for the model to point at. */
export function choosePeers(found: PeerPost[], mine: AccountPost[], postId: string): PeerPost[] {
  // With nothing known to compare with, a post stands after those that are known to have done better than usual.
  const strength = (p: PeerPost) => p.times ?? 0.9;
  const strong = found.filter((p) => p.side === 'strong').sort((a, b) => strength(b) - strength(a) || b.views - a.views).slice(0, STRONG);
  const weak = found.filter((p) => p.side === 'weak').sort((a, b) => strength(a) - strength(b)).slice(0, WEAK);
  const judged = mine.filter((p) => p.postId !== postId && p.times !== null && p.measures.views.now !== null && p.text.trim() !== '').sort((a, b) => b.times! - a.times!);
  strong.push(...judged.filter((p) => p.verdict === 'hit' || p.verdict === 'good').slice(0, 2).map((p) => ownPeer(p, 'strong')));
  weak.push(...judged.filter((p) => p.verdict === 'low').slice(-2).map((p) => ownPeer(p, 'weak')));
  return [...strong, ...weak].map((p, i) => ({ ...p, id: `P${i + 1}` }));
}

/** `picked` is called between choosing the posts and asking about their authors. `videos`: the addresses that became known on the way. */
export async function findPeers(post: AccountPost, mine: AccountPost[], rows: CorpusRow[], picked: () => Promise<void>): Promise<{ peers: PeerPost[]; videos: Map<string, string> }> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const near = post.text.trim() ? nearest(post.text, rows.map((r) => ({ id: r.id, text: r.text })), NEAREST).map((n) => byId.get(n.id)!) : [];
  let choice: ReturnType<typeof parsePicked> = [];
  for (let attempt = 0; attempt < 2 && near.length > 0; attempt++) {
    choice = parsePicked((await generateJson(buildPickPrompt(post, near), pickSchema(), 'post_peers')).text, near.length);
    if (choice) break;
  }

  await picked();
  const now = new Date();
  const middle = median(rows.map((r) => Number(r.views))) ?? 0;
  const found: PeerPost[] = [];
  const authors = new Set<string>();
  const videos = new Map<string, string>();
  const silent = new Set<string>();
  let fails = 0;
  for (const p of choice ?? []) {
    const row = near[p.index]!;
    const author = row.author_handle.toLowerCase();
    if (!authors.has(author) && authors.size >= AUTHORS_ASKED) continue;
    authors.add(author);
    const given = fails < FAILS_IN_A_ROW && !silent.has(author) ? await authorPosts(row.author_handle) : null;
    if (given) fails = 0;
    else if (!silent.has(author)) {
      silent.add(author);
      fails++;
    }
    const theirs = given ?? [];
    const fresh = theirs.find((t) => t.id === row.id);
    if (fresh?.videoUrl) videos.set(row.id, fresh.videoUrl);
    const views = Math.max(Number(row.views), fresh?.views ?? 0);
    const usual = usualViews(theirs.map((t) => ({ postId: t.id, postedAt: t.postedAt, views: t.views })), row.id, now);
    const times = usual ? Math.round((views / usual) * 100) / 100 : null;
    const side = sideOf(views, times, middle, p.sameStory);
    if (!side) continue;
    found.push({
      id: '',
      postId: row.id,
      url: row.url,
      author: row.author_handle,
      text: row.text,
      postedAt: row.posted_at.toISOString(),
      views,
      times,
      likes1k: perThousand(fresh?.likes ?? (row.likes === null ? null : Number(row.likes)), views),
      reposts1k: perThousand(fresh?.reposts ?? (row.reposts === null ? null : Number(row.reposts)), views),
      bookmarks1k: perThousand(fresh?.bookmarks ?? null, views),
      media: row.media_url && row.media_kind ? { url: row.media_url, kind: row.media_kind } : null,
      videoS: fresh?.videoS ?? null,
      side,
      own: false,
      sameStory: p.sameStory,
      why: p.why,
    });
  }
  return { peers: choosePeers(found, mine, post.postId), videos };
}
