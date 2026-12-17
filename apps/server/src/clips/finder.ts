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
  buildMomentPrompt,
  buildVideoPickPrompt,
  buildVideoQueriesPrompt,
  buildVideoSearchPrompt,
  clipVerdict,
  LOOK_AROUND_S,
  momentSchema,
  notShownNote,
  parseMoment,
  parseVideoCandidates,
  parseVideoPick,
  parseVideoQueries,
  parseVisibleAction,
  transcriptText,
  videoPickSchema,
  videoQueriesSchema,
  videoSearchSchema,
  type FoundVideo,
  type Moment,
  type SeenAction,
  type Segment,
  type VideoCandidate,
} from '@xdao/shared';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError, visionConfigured } from '../llm';
import { prepareClipFile } from './cutter';
import { lookForAction, type LookResult } from './look';
import { searchYouTube, subtitles, videoInfo } from './youtube';

const VIDEOS_TO_FIND = 4;
/** An event to be seen: which video has it is learnt only by looking, and a look is cheaper than a web search. */
const EVENT_VIDEOS = 6;
/** How many videos of each of the two searches are opened. */
const VIDEOS_TO_CHECK = 3;
const RESULTS_PER_QUERY = 8;
const MAX_ATTEMPTS = 2;

export interface ClipTarget {
  candidateId: number;
  heroName: string;
  story: string;
  counterpart: string | null;
}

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
      trouble = err;
    }
  }
  if (answered === 0 && trouble) throw trouble;
  if (found.size === 0) return [];

  const videos = [...found.values()];
  const pick = await generateJson(buildVideoPickPrompt({ ...about, videos, max: search.action ? EVENT_VIDEOS : VIDEOS_TO_FIND, action: search.action }), videoPickSchema(), 'video_pick');
  return parseVideoPick(pick.text, videos, search.action ? EVENT_VIDEOS : VIDEOS_TO_FIND);
}

async function fromWebSearch(target: ClipTarget, action: string | null): Promise<VideoCandidate[]> {
  const search = await generateSearchJson(
    buildVideoSearchPrompt({ heroName: target.heroName, story: target.story, counterpart: target.counterpart, max: VIDEOS_TO_FIND, action }),
    videoSearchSchema(),
    'video_web',
  );
  return parseVideoCandidates(search.text, VIDEOS_TO_FIND);
}

async function findClip(target: ClipTarget): Promise<Outcome> {
  // On a second attempt the videos already looked at are not looked at again.
  const tried = await pool.query<{ youtube_id: string }>('select youtube_id from clips where candidate_id = $1', [target.candidateId]);
  const seen = new Set(tried.rows.map((r) => r.youtube_id));

  const search: Search = { ok: 0, trouble: null, action: null, reserve: [] };
  let direct: VideoCandidate[] = [];
  try {
    direct = await fromYouTube(target, seen, search);
  } catch (err) {
    if (err instanceof QuotaError) throw err;
    // The web search below can still find something.
    console.error(`[клипы] ${target.heroName}: поиск по YouTube не удался: ${err instanceof Error ? err.message : String(err)}`);
  }
  // A video in reserve ends the search too: the web search costs far more than it usually adds.
  if ((await checkVideos(target, direct, seen, search)) === 'found' || (await fromReserve(target, search)) === 'found') return 'found';
  if ((await checkVideos(target, await fromWebSearch(target, search.action), seen, search)) === 'found' || (await fromReserve(target, search)) === 'found') return 'found';
  // Not one video could be read: YouTube refuses us, which is not the same as "there is no clip".
  if (search.ok === 0 && search.trouble) throw new Error(search.trouble);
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
    if (err instanceof QuotaError) search.action = null;
    return null;
  }
}

/** Opens the videos one by one until one of them gives a clip. Adds what it looked at to `seen`. */
async function checkVideos(target: ClipTarget, candidates: VideoCandidate[], seen: Set<string>, search: Search): Promise<Outcome> {
  const videos = candidates.filter((v) => !seen.has(v.youtubeId));
  let checked = 0;
  for (const video of videos) {
    if (checked >= (search.action ? EVENT_VIDEOS : VIDEOS_TO_CHECK)) break;
    seen.add(video.youtubeId);
    const info = await videoInfo(video.youtubeId);
    if (!info) continue; // deleted, private or invented link: not worth a row
    checked++;

    const reject = (reason: string) =>
      saveClip(target.candidateId, video.youtubeId, info, { startS: null, endS: null, speaker: 'unknown', quote: null, verdict: 'rejected', reason });

    let segments: Segment[] = [];
    let unread: string | null = null;
    try {
      segments = await subtitles(video.youtubeId);
      search.ok++;
    } catch (err) {
      // One video that is blocked or closed must not end the search: the others may be fine.
      const message = err instanceof Error ? err.message : String(err);
      search.trouble = message;
      unread = `Ролик не открылся. ${message}`.slice(0, 300);
      console.error(`[клипы] ${target.heroName}, ${video.youtubeId}: ${message}`);
      // What is seen needs no subtitles: the frames may still show the event.
      if (!search.action) {
        await reject(unread);
        continue;
      }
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
      await reject(unread && !watched ? unread : looked?.state === 'not-seen' ? 'События в кадре нет, английских субтитров тоже.' : 'У ролика нет английских субтитров.');
      continue;
    }
    const transcript = transcriptText(segments);
    const answer = await generateJson(
      buildMomentPrompt({
        heroName: target.heroName,
        story: target.story,
        counterpart: target.counterpart,
        videoTitle: info.title ?? video.title,
        channel: info.channel,
        transcript: transcript.text,
        truncated: transcript.truncated,
      }),
      momentSchema(),
      'clip_moment',
    );
    const moment = parseMoment(answer.text, transcript.durationS);
    const verdict = clipVerdict(moment);
    // A long video is looked at only around the words: whoever says them, the event may be shown there.
    if (action && moment && looked?.state === 'too-long') {
      looked = await look(target, search, action, video.youtubeId, info, segments, { startS: Math.max(0, moment.startS - LOOK_AROUND_S), endS: moment.endS + LOOK_AROUND_S });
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

/**
 * Looks for a clip for one accepted hero and records the result on the candidate.
 * Returns false when the model quota is used up: the caller should try again later.
 */
export async function processClip(target: ClipTarget): Promise<boolean> {
  await pool.query('update candidates set clip_attempts = clip_attempts + 1 where id = $1', [target.candidateId]);
  try {
    const outcome = await findClip(target);
    await pool.query(
      `update candidates set clip_state = $2, clip_note = $3 where id = $1`,
      [target.candidateId, outcome, outcome === 'none' ? 'Подходящего ролика не нашлось.' : null],
    );
    return true;
  } catch (err) {
    if (err instanceof QuotaError) {
      await pool.query('update candidates set clip_attempts = greatest(clip_attempts - 1, 0) where id = $1', [target.candidateId]);
      return false;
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
    return true;
  }
}

/**
 * The operator wants another clip, or a clip for a hero the thread did not look one up for.
 * Videos already tried are passed over. Null on success; otherwise the reason, and the old clip stays.
 */
export async function findAnotherClip(target: ClipTarget): Promise<string | null> {
  const ok = async () => (await pool.query<{ id: number; file_state: string }>(`select id, file_state from clips where candidate_id = $1 and verdict = 'ok' order by id`, [target.candidateId])).rows;
  const before = (await ok()).map((r) => r.id);
  const refuse = (id: number, reason: string) => pool.query(`update clips set verdict = 'rejected', reason = $2 where id = $1`, [id, reason]);

  const outcome = await findClip(target);
  const fresh = (await ok()).filter((r) => !before.includes(r.id)).pop();
  if (outcome === 'none' || !fresh) {
    if (before.length === 0) await pool.query(`update candidates set clip_state = 'none', clip_note = 'Подходящего ролика не нашлось.' where id = $1`, [target.candidateId]);
    return before.length > 0 ? 'Другого подходящего ролика не нашлось, прежний клип остался на месте.' : 'Подходящего ролика не нашлось.';
  }
  if (fresh.file_state !== 'ready' && before.length > 0) {
    await refuse(fresh.id, 'Файл не скачался, оставлен прежний клип.');
    return 'Новый ролик нашёлся, но не скачался. Прежний клип остался на месте, попробуйте ещё раз.';
  }
  for (const id of before) await refuse(id, 'Заменён другим клипом по вашей просьбе.');
  await pool.query(`update candidates set clip_state = 'found', clip_note = null where id = $1`, [target.candidateId]);
  return null;
}
