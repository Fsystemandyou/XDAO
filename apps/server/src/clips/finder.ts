/**
 * Step 5 for one hero: find videos, read their subtitles, locate the moment
 * where the hero or the other side speaks about the story.
 *
 * Videos come from YouTube's own search first: it costs no web search of the model.
 * Only when none of them gives a clip is the model asked to search the web.
 *
 * When the event of the story could be seen (somebody did something in front of cameras), the
 * frames are looked at as well (clips/look.ts): subtitles lead to words about the event, not to
 * the event. A video that shows it whole and as it was filmed wins; one that shows a part of it, or only tells
 * about it, is kept in reserve and taken when there is nothing better.
 *
 * The stretch is then cut and checked (clips/cutter.ts): a picture that does not
 * move, a stretch without sound or a poor picture is refused.
 */
import {
  bestViews,
  buildMomentPrompt,
  buildVideoPickPrompt,
  buildVideoQueriesPrompt,
  buildVideoSearchPrompt,
  CLIP_MAX_S,
  clipVerdict,
  clock,
  foreignTitle,
  LOOK_AROUND_S,
  momentSchema,
  notShownNote,
  phraseMoment,
  phraseText,
  parseVideoCandidates,
  parseVideoPick,
  parseVideoQueries,
  parseVisibleAction,
  recordSource,
  toPhrases,
  trimProblem,
  videoPickSchema,
  videoQueriesSchema,
  videoSearchSchema,
  X_VIDEO,
  type FoundVideo,
  type Moment,
  type SeenAction,
  type Segment,
  type VideoCandidate,
} from '@xdao/shared';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError, visionConfigured } from '../llm';
import { ownLength, prepareClipFile } from './cutter';
import { lookForAction, type LookResult } from './look';
import { refusedHere, refusedVideos, videosOff, youtube, YouTubeRests } from './gate';
import { canHear, hear, HEAR_MAX_S } from './speech';
import { ownPath } from './own';
import { knownHeight, searchYouTube, subtitles, videoInfo } from './youtube';

const VIDEOS_TO_FIND = 4;
/** An event to be seen: which video has it is learnt only by looking, and a look is cheaper than a web search. */
const EVENT_VIDEOS = 5;
/** How many videos of each of the two searches are opened. */
const VIDEOS_TO_CHECK = 3;
const RESULTS_PER_QUERY = 8;
const MAX_ATTEMPTS = 2;

export interface ClipTarget {
  candidateId: number;
  heroName: string;
  story: string;
  counterpart: string | null;
  /** Asked before every paid step: true when nobody wants the clip any more (the thread was stopped, the request taken back). */
  dropped?: () => Promise<boolean>;
  /** The operator asked for it and waits for an answer now: he is not put off for hours because one video was not given. */
  byHand?: boolean;
}

/** The search was given up by whoever asked for it. Nothing is written down as a result. */
export class Dropped extends Error {
  constructor() {
    super('Поиск клипа остановлен.');
  }
}

const mustBeWanted = async (target: ClipTarget): Promise<void> => {
  if (await target.dropped?.()) throw new Dropped();
};

type Outcome = 'found' | 'none';

async function saveClip(candidateId: number, youtubeId: string, info: { title: string | null; channel: string | null } | null, fields: {
  startS: number | null;
  endS: number | null;
  speaker: string;
  quote: string | null;
  verdict: 'ok' | 'rejected';
  reason: string | null;
  showsAction?: boolean | null;
  seenNote?: string | null;
}): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `insert into clips (candidate_id, youtube_id, title, channel, start_s, end_s, speaker, quote, verdict, reason, shows_action, seen_note)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning id`,
    [candidateId, youtubeId, info?.title ?? null, info?.channel ?? null, fields.startS, fields.endS, fields.speaker, fields.quote, fields.verdict, fields.reason, fields.showsAction ?? null, fields.seenNote ?? null],
  );
  return rows[0]!.id;
}

/** Videos from YouTube's own search: the model only words the phrases and picks from the titles. */
async function fromYouTube(target: ClipTarget, seen: Set<string>, search: Search): Promise<VideoCandidate[]> {
  const about = { heroName: target.heroName, story: target.story, counterpart: target.counterpart };
  const phrases = await generateJson(buildVideoQueriesPrompt(about), videoQueriesSchema(), 'video_queries');
  if (visionConfigured()) search.action = parseVisibleAction(phrases.text);

  const found = new Map<string, FoundVideo>();
  let trouble: unknown = null;
  let answered = 0;
  // One after another: several searches at once from one address look like an attack to YouTube.
  for (const query of parseVideoQueries(phrases.text, target.heroName)) {
    try {
      for (const video of await searchYouTube(query, RESULTS_PER_QUERY)) {
        if (!seen.has(video.youtubeId) && !found.has(video.youtubeId)) found.set(video.youtubeId, video);
      }
      answered++;
    } catch (err) {
      if (err instanceof YouTubeRests) throw err;
      trouble = err;
    }
  }
  if (answered === 0 && trouble) throw trouble;
  if (found.size === 0) return [];
  // The number on the card, for which a search of its own used to be made.
  await pool.query('update candidates set youtube_max = $2, youtube_at = now() where id = $1 and youtube_at is null', [target.candidateId, bestViews([...found.values()], target.heroName)]);

  const mute = await withoutWords([...found.keys()]);
  // What is to be seen needs no words: then a title in another alphabet is no reason to pass a video over.
  const videos = [...found.values()].filter((v) => search.action || (!foreignTitle(v.title) && !mute.has(v.youtubeId)));
  if (videos.length === 0) return [];
  const pick = await generateJson(buildVideoPickPrompt({ ...about, videos, max: search.action ? EVENT_VIDEOS : VIDEOS_TO_FIND, action: search.action }), videoPickSchema(), 'video_pick');
  return parseVideoPick(pick.text, videos, search.action ? EVENT_VIDEOS : VIDEOS_TO_FIND);
}

/** Videos opened before, for whichever hero, only to learn that they have no English subtitles: they still have none. */
async function withoutWords(ids: string[]): Promise<Set<string>> {
  const { rows } = await pool.query<{ id: string }>(`select distinct youtube_id as id from clips where youtube_id = any($1::text[]) and reason like '%английских субтитров%'`, [ids]);
  return new Set(rows.map((r) => r.id));
}

async function fromWebSearch(target: ClipTarget, action: string | null): Promise<VideoCandidate[]> {
  // Told what was opened already: of eleven such searches on 17.12.2026 ten brought only the videos YouTube's own search had given.
  const rows = await pool.query<{ youtubeId: string; title: string | null; reason: string | null }>(
    'select youtube_id as "youtubeId", title, reason from clips where candidate_id = $1 order by id desc',
    [target.candidateId],
  );
  // One that YouTube refused to give was not looked at: it may be the right one.
  const tried = rows.rows.filter((r, i, all) => !refusedHere(r.reason ?? '') && all.findIndex((o) => o.youtubeId === r.youtubeId) === i);
  const search = await generateSearchJson(
    buildVideoSearchPrompt({ heroName: target.heroName, story: target.story, counterpart: target.counterpart, max: VIDEOS_TO_FIND, action, tried }),
    videoSearchSchema(),
    'video_web',
  );
  return parseVideoCandidates(search.text, VIDEOS_TO_FIND);
}

/** Looks through the videos, then takes what is in reserve. A rest of YouTube must not throw away a moment already found: its file comes later. */
async function chooseFrom(target: ClipTarget, videos: VideoCandidate[], seen: Set<string>, search: Search): Promise<Outcome> {
  try {
    if ((await checkVideos(target, videos, seen, search)) === 'found') return 'found';
  } catch (err) {
    if (err instanceof YouTubeRests && (await fromReserve(target, search)) === 'found') return 'found';
    throw err;
  }
  return fromReserve(target, search);
}

/** Videos picked for a hero before YouTube's rest broke the search off: the next attempt opens them at once instead of spending requests on the same search. */
interface Picked { at: number; videos: VideoCandidate[]; action: string | null; web: boolean }
const picked = new Map<number, Picked>();
const PICKED_MS = 24 * 3600_000;

/** Also written down: the card shows the links, and a restart of the dispatcher does not make the search be done again. */
async function keepPicked(candidateId: number, p: Picked): Promise<void> {
  picked.set(candidateId, p);
  await pool.query('update candidates set found_videos = $2::jsonb where id = $1', [candidateId, JSON.stringify({ ...p, done: false })]);
}

/** The search has ended: the next one begins anew. The links stay on the card. */
async function closePicked(candidateId: number): Promise<void> {
  picked.delete(candidateId);
  await pool.query(`update candidates set found_videos = found_videos || '{"done": true}'::jsonb where id = $1 and found_videos is not null`, [candidateId]);
}

async function pickedBefore(candidateId: number): Promise<Picked | null> {
  const here = picked.get(candidateId);
  if (here) return here;
  const { rows } = await pool.query<{ found_videos: (Picked & { done: boolean }) | null }>('select found_videos from candidates where id = $1', [candidateId]);
  const kept = rows[0]?.found_videos;
  return kept && !kept.done ? { at: kept.at, videos: kept.videos, action: kept.action, web: kept.web } : null;
}

async function findClip(target: ClipTarget): Promise<Outcome> {
  try {
    const outcome = await searchClip(target);
    await closePicked(target.candidateId);
    return outcome;
  } catch (err) {
    // Whoever comes back later (YouTube rests, a model's quota is used up, a request was taken back while the thread
    // still waits) opens the same videos without asking for them again.
    if (!(err instanceof YouTubeRests || err instanceof QuotaError || err instanceof Dropped)) await closePicked(target.candidateId);
    throw err;
  }
}

async function searchClip(target: ClipTarget): Promise<Outcome> {
  // Before the first question to a model: without YouTube its answer would be thrown away.
  if (youtube.resting()) throw new YouTubeRests();
  // On a second attempt the videos already looked at are not looked at again.
  // One that YouTube refused to give was not looked at.
  const tried = await pool.query<{ youtube_id: string; reason: string | null; at: Date }>('select youtube_id, reason, created_at as at from clips where candidate_id = $1', [target.candidateId]);
  const seen = new Set(tried.rows.filter((r) => !refusedHere(r.reason ?? '')).map((r) => r.youtube_id));

  const search: Search = { ok: 0, trouble: null, refused: 0, action: null, reserve: [] };
  let direct: VideoCandidate[] = [];
  const before = await pickedBefore(target.candidateId);
  const kept = before && Date.now() - before.at < PICKED_MS ? before : null;
  // When this search began, however many times the hero comes back to it: videos read since then count as read.
  const startedAt = kept?.at ?? Date.now();
  // Videos of this very search that did open when the hero was here before: after them "nothing fits" is an answer, not a failure.
  // Older rows do not count: with a broken tool every video "does not open", and that must be said.
  const readBefore = kept ? tried.rows.filter((r) => r.at.getTime() >= kept.at && !refusedHere(r.reason ?? '') && !(r.reason ?? '').startsWith('Ролик не открылся')).length : 0;
  // A thread comes back later for nothing. The operator is told to wait only when not one video was given.
  const mustWait = () => youtube.resting() || (target.byHand ? search.ok === 0 && search.refused > 0 : search.refused > 0);
  try {
    if (kept) {
      direct = kept.videos;
      search.action = kept.action;
    } else {
      direct = await fromYouTube(target, seen, search);
      if (direct.length > 0) await keepPicked(target.candidateId, { at: startedAt, videos: direct, action: search.action, web: false });
    }
  } catch (err) {
    if (err instanceof QuotaError || err instanceof YouTubeRests) throw err;
    // The web search below can still find something.
    console.error(`[клипы] ${target.heroName}: поиск по YouTube не удался: ${err instanceof Error ? err.message : String(err)}`);
  }
  // A video in reserve ends the search too: the web search costs far more than it usually adds.
  if ((await chooseFrom(target, direct, seen, search)) === 'found') return 'found';
  // Some videos were not given to this server, and one of them may be the right one. A search of the web costs the most
  // and brings links to the same closed door: of eleven on 17.12.2026 nine ended without a clip. The hero comes back
  // later with the same videos, and the attempt is not counted.
  if (mustWait()) throw new YouTubeRests();
  if (!kept?.web) {
    await mustBeWanted(target);
    const web = await fromWebSearch(target, search.action);
    // Kept together with "the web has been searched": a rest of YouTube must not make it be paid for a second time.
    await keepPicked(target.candidateId, { at: startedAt, videos: [...direct, ...web], action: search.action, web: true });
    if ((await chooseFrom(target, web, seen, search)) === 'found') return 'found';
    if (mustWait()) throw new YouTubeRests();
  }
  // Not one video could be read, which is not the same as "there is no clip".
  if (search.ok + readBefore === 0 && search.trouble) throw new Error(search.trouble);
  if (search.refused > 0) throw new Error('Среди открывшихся роликов подходящего нет, а часть роликов YouTube сейчас не отдал. Попробуйте через час или дайте ролик своим файлом.');
  return 'none';
}

type VideoInfo = { title: string | null; channel: string | null };

type Reserved = { youtubeId: string; info: VideoInfo } & (
  | { kind: 'part'; seen: SeenAction }
  | { kind: 'words'; moment: Moment; showsAction: false | null; what: string | null }
);

/** What is known while one hero's videos are looked through. */
interface Search {
  /** What a camera would have shown; null when the story had nothing to see or nobody can look at frames. */
  action: string | null;
  /** Videos good enough when none shows the whole event. */
  reserve: Reserved[];
  /** Videos that could be opened. */
  ok: number;
  /** What the last video that did not open said. */
  trouble: string | null;
  /** Videos YouTube refused to give to this server: they may be the right ones. */
  refused: number;
}

/** Saves the stretch and cuts it. 'none' means the picture or the sound is unfit. */
async function take(target: ClipTarget, youtubeId: string, info: VideoInfo, stretch: { startS: number; endS: number }, fields: {
  speaker: string;
  quote: string | null;
  reason: string | null;
  showsAction: boolean | null;
  seenNote: string | null;
}): Promise<Outcome> {
  const id = await saveClip(target.candidateId, youtubeId, info, { ...fields, startS: stretch.startS, endS: stretch.endS, verdict: 'ok' });
  const file = await prepareClipFile({ id, youtubeId, startS: stretch.startS, endS: stretch.endS });
  // A photo with a voice over it or a silent stretch is not a clip: try the next video.
  // 'error' means a tool failed; the moment is kept and the file is retried later.
  return file.state === 'rejected' ? 'none' : 'found';
}

const takeSeen = (target: ClipTarget, youtubeId: string, info: VideoInfo, seen: SeenAction) =>
  take(target, youtubeId, info, seen, { speaker: 'unknown', quote: null, reason: seen.what, showsAction: true, seenNote: [seen.original ? '' : 'поверх чужой голос или рамка.', seen.whole ? '' : 'видна только часть.', seen.what ?? ''].filter(Boolean).join(' ') || null });

/**
 * No video shows the whole event as it was filmed. In order: a part of it, somebody's own words
 * about it, and only then the event under another person's voice. The card says which it is.
 */
async function fromReserve(target: ClipTarget, search: Search): Promise<Outcome> {
  const rank = (r: Reserved) => (r.kind === 'words' ? 1 : r.seen.original ? 0 : 2);
  const inOrder = [...search.reserve].sort((a, b) => rank(a) - rank(b));
  search.reserve = [];
  for (const next of inOrder) {
    const { youtubeId, info } = next;
    if (next.kind === 'part') {
      if ((await takeSeen(target, youtubeId, info, next.seen)) === 'found') return 'found';
      continue;
    }
    const { moment, showsAction, what } = next;
    const taken = await take(target, youtubeId, info, moment, {
      speaker: moment.speaker,
      quote: moment.quote,
      reason: moment.reason,
      showsAction,
      seenNote: showsAction === false ? notShownNote(what) : null,
    });
    if (taken === 'found') return 'found';
  }
  return 'none';
}

/**
 * Looks at the frames. A trouble with one video only means that it was not looked at. With the quota of
 * the one model that can see used up nobody looks any more: the search goes on by the words alone.
 */
async function look(target: ClipTarget, search: Search, action: string, youtubeId: string, info: VideoInfo, segments: Segment[], stretch?: { startS: number; endS: number }): Promise<LookResult | null> {
  try {
    const result = await lookForAction({ youtubeId, heroName: target.heroName, action, title: info.title, channel: info.channel, segments, stretch });
    console.log(
      `[клипы] ${target.heroName}, ${youtubeId}: ${result.state === 'seen' ? `событие в кадре${result.seen.whole ? '' : ' частично'}${result.seen.original ? '' : ', поверх чужой голос или рамка,'} ${Math.floor(result.seen.actionStartS)}–${Math.ceil(result.seen.actionEndS)} с, отрезок ${result.seen.startS}–${result.seen.endS} с` : result.state === 'not-seen' ? 'события в кадре нет' : 'ролик длинный, сначала ищу место по субтитрам'}`,
    );
    return result;
  } catch (err) {
    console.error(`[клипы] ${target.heroName}, ${youtubeId}: кадры не посмотрел: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof YouTubeRests) throw err;
    if (err instanceof QuotaError) search.action = null;
    return null;
  }
}

/** The stretch of the speech where the story is told. The model names phrases, their times come from the subtitles. */
async function findMoment(target: ClipTarget, segments: Segment[], info: VideoInfo): Promise<Moment | null> {
  const phrases = toPhrases(segments);
  const transcript = phraseText(phrases, 60_000, { names: [target.heroName, ...(target.counterpart ? [target.counterpart] : [])], moreChars: 24_000 });
  const answer = await generateJson(
    buildMomentPrompt({ heroName: target.heroName, story: target.story, counterpart: target.counterpart, videoTitle: info.title, channel: info.channel, transcript: transcript.text, truncated: transcript.truncated, gaps: transcript.gaps }),
    momentSchema(),
    'clip_moment',
  );
  return phraseMoment(answer.text, phrases);
}

/** Opens the videos one by one until one of them gives a clip. Adds what it looked at to `seen`. */
async function checkVideos(target: ClipTarget, candidates: VideoCandidate[], seen: Set<string>, search: Search, named = false): Promise<Outcome> {
  const videos = candidates.filter((v) => !seen.has(v.youtubeId));
  let checked = 0;
  for (const video of videos) {
    if (checked >= (search.action ? EVENT_VIDEOS : VIDEOS_TO_CHECK)) break;
    // Refused less than an hour ago: asked for again now, it only brings YouTube's next rest nearer.
    // Not so for the one video the operator has named himself: his request is asked of YouTube.
    if (!named && refusedVideos.waits(video.youtubeId)) {
      search.refused++;
      continue;
    }
    await mustBeWanted(target);
    seen.add(video.youtubeId);
    const info = await videoInfo(video.youtubeId);
    if (!info) continue; // deleted, private or invented link: not worth a row
    checked++;

    const reject = (reason: string) =>
      saveClip(target.candidateId, video.youtubeId, info, { startS: null, endS: null, speaker: 'unknown', quote: null, verdict: 'rejected', reason });

    let segments: Segment[] = [];
    let unread: string | null = null;
    let refused = false;
    try {
      segments = await subtitles(video.youtubeId);
      search.ok++;
      refusedVideos.opened(video.youtubeId);
    } catch (err) {
      if (err instanceof YouTubeRests) throw err;
      // One video that is blocked or closed must not end the search: the others may be fine.
      const message = err instanceof Error ? err.message : String(err);
      // Refused once more than it is forgiven: from now on it is a video that does not open, and the search goes on without it.
      const givenUp = refusedHere(message) && refusedVideos.refused(video.youtubeId);
      refused = refusedHere(message) && !givenUp;
      const said = givenUp ? 'YouTube несколько раз, с перерывами в час, отказался отдать этот ролик серверу.' : message;
      search.trouble = said;
      if (refused) search.refused++;
      unread = `Ролик не открылся. ${said}`.slice(0, 300);
      console.error(`[клипы] ${target.heroName}, ${video.youtubeId}: ${message}`);
      // A video YouTube did not give us this time may open the next time: it is not written down as tried.
      // Its frames are behind the same door: on 17.12.2026 asking for them at once was the second refusal that began a rest.
      if (refused) continue;
      if (givenUp) {
        await reject(unread);
        continue;
      }
      // What is seen needs no subtitles: the frames may still show the event.
      if (!search.action) {
        await reject(unread);
        continue;
      }
    }

    // A picture too poor for a post is known from the video's page: no need to read, look and download first.
    const height = await knownHeight(video.youtubeId);
    if (height !== null && height < X_VIDEO.minHeight) {
      await reject(`Низкое качество картинки: ${height}p.`);
      continue;
    }

    const { action } = search;
    let looked: LookResult | null = null;
    if (action) {
      looked = await look(target, search, action, video.youtubeId, info, segments);
      if (looked?.state === 'seen') {
        if (!looked.seen.whole || !looked.seen.original) search.reserve.push({ kind: 'part', youtubeId: video.youtubeId, info, seen: looked.seen });
        else if ((await takeSeen(target, video.youtubeId, info, looked.seen)) === 'found') return 'found';
        continue;
      }
    }

    if (segments.length === 0) {
      const watched = looked !== null && looked.state !== 'too-long';
      if (unread && watched) search.ok++;
      if (refused && !watched) continue;
      await reject(unread && !watched ? unread : looked?.state === 'not-seen' ? 'События в кадре нет, английских субтитров тоже.' : 'У ролика нет английских субтитров.');
      continue;
    }
    const moment = await findMoment(target, segments, { title: info.title ?? video.title, channel: info.channel });
    const verdict = clipVerdict(moment);
    // A long video is looked at only around the words: whoever says them, the event may be shown there.
    if (action && moment && looked?.state === 'too-long') {
      looked = await look(target, search, action, video.youtubeId, info, segments, { startS: Math.max(0, Math.floor(moment.startS) - LOOK_AROUND_S), endS: moment.endS + LOOK_AROUND_S });
      if (looked?.state === 'seen') {
        if (!looked.seen.whole || !looked.seen.original) search.reserve.push({ kind: 'part', youtubeId: video.youtubeId, info, seen: looked.seen });
        else if ((await takeSeen(target, video.youtubeId, info, looked.seen)) === 'found') return 'found';
        continue;
      }
    }

    if (!verdict.ok || !moment) {
      await saveClip(target.candidateId, video.youtubeId, info, {
        startS: moment?.startS ?? null,
        endS: moment?.endS ?? null,
        speaker: moment?.speaker ?? 'unknown',
        quote: moment?.quote ?? null,
        verdict: 'rejected',
        reason: verdict.reason,
        showsAction: looked?.state === 'not-seen' ? false : null,
      });
      continue;
    }
    if (looked?.state === 'not-seen' && looked.stills) {
      await reject('Ролик собран из фотографий с голосом за кадром.');
      continue;
    }
    if (action) {
      // The words fit, but the event is not in the frame: perhaps the next video shows it.
      const notSeen = looked?.state === 'not-seen' ? looked : null;
      search.reserve.push({ kind: 'words', youtubeId: video.youtubeId, info, moment, showsAction: notSeen ? false : null, what: notSeen?.what ?? null });
      continue;
    }
    // The story had nothing to see: the words are the moment. Cut it and check the picture and the sound.
    const taken = await take(target, video.youtubeId, info, moment, { speaker: moment.speaker, quote: moment.quote, reason: moment.reason, showsAction: null, seenNote: null });
    if (taken === 'found') return 'found';
  }
  return 'none';
}

/** Marks the hero as being looked after. False: somebody else is at it. A mark an hour old was left behind when the database went away. */
async function begin(candidateId: number): Promise<boolean> {
  return Boolean((await pool.query('update candidates set clip_started_at = now() where id = $1 and (clip_started_at is null or clip_started_at < now() - interval \'1 hour\')', [candidateId])).rowCount);
}
const end = (candidateId: number) => pool.query('update candidates set clip_started_at = null where id = $1', [candidateId]);

/** A dispatcher that was closed halfway leaves its marks behind. Called once, when a new one starts. */
export async function forgetUnfinished(): Promise<void> {
  await pool.query('update candidates set clip_started_at = null where clip_started_at is not null');
  // A search broken off twice together with the dispatcher has both its attempts counted and nobody to end it:
  // the card would say "the clip is being looked for" for ever.
  await pool.query(
    `update candidates set clip_state = 'error', clip_note = 'Поиск клипа дважды обрывался вместе с диспетчером. Клип можно найти кнопкой на карточке.'
      where status = 'accepted' and clip_state = 'pending' and clip_attempts >= $1`,
    [MAX_ATTEMPTS],
  );
}

/**
 * Looks for a clip for one accepted hero and records the result on the candidate.
 * How the turn ended: see ClipWork.
 */
export async function processClip(target: ClipTarget): Promise<ClipWork> {
  if (!(await begin(target.candidateId))) return 'done';
  // Stopped by the operator while its heroes were being looked after: the videos left and the search of the web are not paid for.
  const dropped = async () =>
    Boolean((await pool.query('select 1 from candidates c join threads t on t.id = c.thread_id where c.id = $1 and t.stopped_at is not null', [target.candidateId])).rowCount);
  try {
    return await lookUp({ ...target, dropped });
  } finally {
    await end(target.candidateId);
  }
}

/**
 * Only finds the videos and writes them down: while YouTube gives no videos to this server it still answers
 * searches, and the links on the card are what the operator can work with. The clip is looked for in them later.
 * So the search goes on also while the videos rest. Only when searches are refused too do the links come from the
 * model's search of the web, and YouTube's own search is still made later.
 */
export async function listVideos(target: ClipTarget, linksOnly = false): Promise<ClipWork> {
  if (!(await begin(target.candidateId))) return 'done';
  try {
    if (await pickedBefore(target.candidateId)) return 'listed';
    if (youtube.searchResting()) {
      const found = await fromWebSearch(target, null);
      const infos = await Promise.all(found.map((v) => videoInfo(v.youtubeId).catch(() => ({ title: v.title, channel: null }))));
      const videos = found.flatMap((v, i) => (infos[i] ? [{ ...v, title: infos[i]!.title ?? v.title, channel: infos[i]!.channel }] : []));
      await keepPicked(target.candidateId, { at: Date.now(), videos, action: null, web: true });
      await closePicked(target.candidateId);
      return 'listed';
    }
    const tried = await pool.query<{ youtube_id: string }>('select youtube_id from clips where candidate_id = $1', [target.candidateId]);
    const search: Search = { ok: 0, trouble: null, refused: 0, action: null, reserve: [] };
    const direct = await fromYouTube(target, new Set(tried.rows.map((r) => r.youtube_id)), search);
    // Links a search of the web brought before stay behind YouTube's own.
    const { rows } = await pool.query<{ videos: VideoCandidate[] | null }>(`select found_videos->'videos' as videos from candidates where id = $1`, [target.candidateId]);
    const videos = [...direct, ...(rows[0]?.videos ?? []).filter((v) => !direct.some((d) => d.youtubeId === v.youtubeId))];
    // "Nothing found" is written down too, or the hero would be searched for without end.
    await keepPicked(target.candidateId, { at: Date.now(), videos, action: search.action, web: false });
    return 'listed';
  } catch (err) {
    if (err instanceof QuotaError || err instanceof YouTubeRests) return 'wait';
    console.error(`[клипы] ${target.heroName}: ссылки не собрал: ${err instanceof Error ? err.message : String(err)}`);
    // With videos switched off there is no other search to fall back on.
    if (linksOnly || videosOff()) return 'put-off';
    // The ordinary search counts its attempts and says on the card what went wrong.
    return await lookUp(target);
  } finally {
    await end(target.candidateId);
  }
}

/**
 * How a hero's turn ended. 'listed': only its videos were written down, the clip is still to be looked for. 'wait': a model's quota is used up or YouTube rests, nobody else should start now.
 * 'put-off': YouTube did not give some of this hero's videos, the others go on. 'dropped': the thread was stopped.
 */
export type ClipWork = 'done' | 'listed' | 'wait' | 'put-off' | 'dropped';

async function lookUp(target: ClipTarget): Promise<ClipWork> {
  await pool.query('update candidates set clip_attempts = clip_attempts + 1 where id = $1', [target.candidateId]);
  try {
    const outcome = await findClip(target);
    await pool.query(
      `update candidates set clip_state = $2, clip_note = $3 where id = $1`,
      [target.candidateId, outcome, outcome === 'none' ? 'Подходящего ролика не нашлось.' : null],
    );
    return 'done';
  } catch (err) {
    if (err instanceof QuotaError || err instanceof YouTubeRests || err instanceof Dropped) {
      await pool.query('update candidates set clip_attempts = greatest(clip_attempts - 1, 0) where id = $1', [target.candidateId]);
      // Said on the card: "the clip is being looked for" for an hour with no word why looks like a panel that hangs.
      if (err instanceof YouTubeRests) {
        await pool.query(
          `update candidates set clip_note = 'YouTube пока не отдал серверу часть роликов. Панель вернётся к этому герою сама; ролик можно дать и своим файлом.'
            where id = $1 and clip_state = 'pending'`,
          [target.candidateId],
        );
      }
      return err instanceof Dropped ? 'dropped' : err instanceof QuotaError || youtube.resting() ? 'wait' : 'put-off';
    }
    const message = err instanceof Error ? err.message.slice(0, 300) : 'Неизвестная ошибка.';
    // After the last attempt the hero keeps its place in the results, marked "clip not checked".
    await pool.query(
      `update candidates
          set clip_state = case when clip_attempts >= $2 then 'error' else clip_state end,
              clip_note = $3
        where id = $1`,
      [target.candidateId, MAX_ATTEMPTS, message],
    );
    return 'done';
  }
}

/**
 * The operator wants another clip, or a clip for a hero the thread did not look one up for.
 * Videos already tried are passed over. Null on success; otherwise the reason, and the old clip stays.
 */
export const findAnotherClip = (target: ClipTarget) => replaceClip(target, () => findClip(target), 'Подходящего ролика не нашлось.');

/**
 * A clip from the video the operator named. With the edges given it is simply cut; without them the moment
 * is looked for in that one video, the way it is done for a video found by the panel.
 */
export function clipFromLink(target: ClipTarget, youtubeId: string, edges: { startS: number; endS: number } | null): Promise<string | null> {
  return replaceClip(
    target,
    async () => {
      const info = await videoInfo(youtubeId);
      if (!info) throw new Error('Ролик по ссылке не открылся: он удалён, закрыт или его нельзя показывать на других сайтах.');
      if (edges) {
        const taken = await take(target, youtubeId, info, edges, { speaker: 'unknown', quote: null, reason: 'Ролик и отрезок выбраны вами.', showsAction: null, seenNote: null });
        if (taken === 'found') return taken;
        // The operator has named the place: what is wrong with it must be said, not "nothing found".
        const { rows } = await pool.query<{ reason: string | null }>('select reason from clips where candidate_id = $1 and youtube_id = $2 order by id desc limit 1', [target.candidateId, youtubeId]);
        throw new Error(rows[0]?.reason ?? 'Этот отрезок не подошёл.');
      }
      const search: Search = { ok: 0, trouble: null, refused: 0, action: null, reserve: [] };
      const outcome = await checkVideos(target, [{ youtubeId, title: info.title, why: null }], new Set(), search, true);
      if (outcome === 'none' && search.trouble) throw new Error(search.trouble);
      return outcome;
    },
    'В этом ролике панель нужный момент не нашла. Снимите его сами: «Свой ролик», ссылка, «Снять самому».',
  );
}

/** The recorder starts a moment early: a stretch of exactly the longest length comes a little longer, and is taken as it is. */
const RECORDED_OVER_S = 2;

/** A clip from the operator's own file. Without the edges the whole file is taken. */
export function clipFromFile(target: ClipTarget, id: string, edges: { startS: number; endS: number } | null): Promise<string | null> {
  return replaceClip(
    target,
    async () => {
      const length = await ownLength(id);
      if (length === null) throw new Error('Этот файл не открылся как видео. Подойдут mp4, mov, mkv, webm и avi.');
      // Longer than a post may be and no edges given: the speech is recognised and the moment looked for in it, as in any video.
      let moment: Moment | null = null;
      if (!edges && length > CLIP_MAX_S + RECORDED_OVER_S && length <= HEAR_MAX_S && canHear()) {
        const said = await hear(ownPath(id), length, () => mustBeWanted(target));
        moment = said.segments.length > 0 ? await findMoment(target, said.segments, { title: null, channel: null }) : null;
        if (!moment) throw new Error(`В файле ${clock(length)}, нужный момент панель в нём не услышала. Выберите файл ещё раз и отметьте кусок кнопками «начало здесь» и «конец здесь».`);
      }
      const stretch = edges ?? moment ?? { startS: 0, endS: Math.min(Math.round(length * 100) / 100, length <= CLIP_MAX_S + RECORDED_OVER_S ? CLIP_MAX_S : length) };
      if (stretch.startS >= length) throw new Error(`В файле всего ${clock(length)}: начало отрезка дальше его конца.`);
      const wrong = trimProblem(stretch.startS, stretch.endS);
      if (wrong) throw new Error(edges ? wrong : `${wrong} В файле ${clock(length)}: выберите его ещё раз и отметьте кусок кнопками «начало здесь» и «конец здесь».`);
      // Recorded from YouTube's player: the card and the notes name the video, as for any other clip.
      const source = recordSource(id);
      const info = source ? await videoInfo(source.youtubeId).catch(() => null) : null;
      await take(target, id, info ?? { title: null, channel: null }, stretch, { speaker: moment?.speaker ?? 'unknown', quote: moment?.quote ?? null, reason: moment?.reason ?? (source ? 'Отрезок записан вами из плеера YouTube.' : 'Файл дан вами.'), showsAction: null, seenNote: null });
      const { rows } = await pool.query<{ id: number; file_state: string; file_note: string | null; reason: string | null }>('select id, file_state, file_note, reason from clips where candidate_id = $1 and youtube_id = $2 order by id desc limit 1', [target.candidateId, id]);
      const made = rows[0]!;
      if (made.file_state === 'ready') return 'found';
      const why = made.file_note ?? made.reason ?? 'Файл не подошёл.';
      await pool.query(`update clips set verdict = 'rejected', file_state = 'none', reason = $2 where id = $1`, [made.id, why]);
      throw new Error(why);
    },
    'Файл не подошёл.',
  );
}

async function replaceClip(target: ClipTarget, find: () => Promise<Outcome>, nothing: string): Promise<string | null> {
  if (!(await begin(target.candidateId))) return 'Клип для этого героя как раз ищется.';
  try {
    return await swapClip(target, find, nothing);
  } finally {
    await end(target.candidateId);
  }
}

async function swapClip(target: ClipTarget, find: () => Promise<Outcome>, nothing: string): Promise<string | null> {
  const ok = async () => (await pool.query<{ id: number; file_state: string }>(`select id, file_state from clips where candidate_id = $1 and verdict = 'ok' order by id`, [target.candidateId])).rows;
  const before = (await ok()).map((r) => r.id);
  const refuse = (id: number, reason: string) => pool.query(`update clips set verdict = 'rejected', reason = $2 where id = $1`, [id, reason]);

  const outcome = await find();
  const fresh = (await ok()).filter((r) => !before.includes(r.id)).pop();
  // Taken back while the search was on: the clip that was there stays, whatever has been found.
  // With no clip before there is nothing to protect, and what was found is a gain.
  if (before.length > 0 && (await target.dropped?.())) {
    if (fresh) await refuse(fresh.id, 'Найден после того, как поиск отменили.');
    throw new Dropped();
  }
  if (outcome === 'none' || !fresh) {
    if (before.length === 0) await pool.query(`update candidates set clip_state = 'none', clip_note = 'Подходящего ролика не нашлось.' where id = $1`, [target.candidateId]);
    return before.length > 0 ? `${nothing} Прежний клип остался на месте.` : nothing;
  }
  if (fresh.file_state !== 'ready' && before.length > 0) {
    await refuse(fresh.id, 'Файл не скачался, оставлен прежний клип.');
    return 'Новый ролик нашёлся, но не скачался. Прежний клип остался на месте, попробуйте ещё раз.';
  }
  for (const id of before) await refuse(id, 'Заменён другим клипом по вашей просьбе.');
  await pool.query(`update candidates set clip_state = 'found', clip_note = null where id = $1`, [target.candidateId]);
  return null;
}
