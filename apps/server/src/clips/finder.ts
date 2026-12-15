/**
 * Step 5 for one hero: find videos, read their subtitles, locate the moment
 * where the hero or the other side speaks about the story.
 *
 * Videos come from YouTube's own search first: it costs no web search of the model.
 * Only when none of them gives a clip is the model asked to search the web.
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
  momentSchema,
  parseMoment,
  parseVideoCandidates,
  parseVideoPick,
  parseVideoQueries,
  transcriptText,
  videoPickSchema,
  videoQueriesSchema,
  videoSearchSchema,
  type FoundVideo,
  type VideoCandidate,
} from '@xdao/shared';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError } from '../llm';
import { prepareClipFile } from './cutter';
import { searchYouTube, subtitles, videoInfo } from './youtube';

const VIDEOS_TO_FIND = 4;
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
}): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `insert into clips (candidate_id, youtube_id, title, channel, start_s, end_s, speaker, quote, verdict, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id`,
    [candidateId, youtubeId, info?.title ?? null, info?.channel ?? null, fields.startS, fields.endS, fields.speaker, fields.quote, fields.verdict, fields.reason],
  );
  return rows[0]!.id;
}

/** Videos from YouTube's own search: the model only words the phrases and picks from the titles. */
async function fromYouTube(target: ClipTarget, seen: Set<string>): Promise<VideoCandidate[]> {
  const about = { heroName: target.heroName, story: target.story, counterpart: target.counterpart };
  const phrases = await generateJson(buildVideoQueriesPrompt(about), videoQueriesSchema(), 'video_queries');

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
  const pick = await generateJson(buildVideoPickPrompt({ ...about, videos, max: VIDEOS_TO_FIND }), videoPickSchema(), 'video_pick');
  return parseVideoPick(pick.text, videos, VIDEOS_TO_FIND);
}

async function fromWebSearch(target: ClipTarget): Promise<VideoCandidate[]> {
  const search = await generateSearchJson(
    buildVideoSearchPrompt({ heroName: target.heroName, story: target.story, counterpart: target.counterpart, max: VIDEOS_TO_FIND }),
    videoSearchSchema(),
  );
  return parseVideoCandidates(search.text, VIDEOS_TO_FIND);
}

async function findClip(target: ClipTarget): Promise<Outcome> {
  // On a second attempt the videos already looked at are not looked at again.
  const tried = await pool.query<{ youtube_id: string }>('select youtube_id from clips where candidate_id = $1', [target.candidateId]);
  const seen = new Set(tried.rows.map((r) => r.youtube_id));

  let direct: VideoCandidate[] = [];
  try {
    direct = await fromYouTube(target, seen);
  } catch (err) {
    if (err instanceof QuotaError) throw err;
    // The web search below can still find something.
    console.error(`[клипы] ${target.heroName}: поиск по YouTube не удался: ${err instanceof Error ? err.message : String(err)}`);
  }
  if ((await checkVideos(target, direct, seen)) === 'found') return 'found';
  return checkVideos(target, await fromWebSearch(target), seen);
}

/** Opens the videos one by one until one of them gives a clip. Adds what it looked at to `seen`. */
async function checkVideos(target: ClipTarget, candidates: VideoCandidate[], seen: Set<string>): Promise<Outcome> {
  const videos = candidates.filter((v) => !seen.has(v.youtubeId));
  let checked = 0;
  for (const video of videos) {
    if (checked >= VIDEOS_TO_CHECK) break;
    seen.add(video.youtubeId);
    const info = await videoInfo(video.youtubeId);
    if (!info) continue; // deleted, private or invented link: not worth a row
    checked++;

    const reject = (reason: string) =>
      saveClip(target.candidateId, video.youtubeId, info, { startS: null, endS: null, speaker: 'unknown', quote: null, verdict: 'rejected', reason });

    const segments = await subtitles(video.youtubeId);
    if (segments.length === 0) {
      await reject('У ролика нет английских субтитров.');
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
    const clipId = await saveClip(target.candidateId, video.youtubeId, info, {
      startS: moment?.startS ?? null,
      endS: moment?.endS ?? null,
      speaker: moment?.speaker ?? 'unknown',
      quote: moment?.quote ?? null,
      verdict: verdict.ok ? 'ok' : 'rejected',
      reason: verdict.reason ?? moment?.reason ?? null,
    });
    if (!verdict.ok || !moment) continue;

    // The words fit. Now cut the stretch and look at the picture and the sound.
    const file = await prepareClipFile({ id: clipId, youtubeId: video.youtubeId, startS: moment.startS, endS: moment.endS });
    // A photo with a voice over it or a silent stretch is not a clip: try the next video.
    if (file.state === 'rejected') continue;
    // 'error' means a tool failed; the moment is kept and the file is retried later.
    return 'found';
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
