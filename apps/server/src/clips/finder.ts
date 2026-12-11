/**
 * Step 5 for one hero: find videos, read their subtitles, locate the moment
 * where the hero or the other side speaks about the story.
 *
 * Not checked automatically yet: whether the picture is live footage or a photo
 * with sound, and picture quality. The operator sees the clip in the card.
 */
import {
  buildMomentPrompt,
  buildVideoSearchPrompt,
  clipVerdict,
  momentSchema,
  parseMoment,
  parseVideoCandidates,
  transcriptText,
  videoSearchSchema,
} from '@xdao/shared';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError } from '../llm';
import { subtitles, videoInfo } from './youtube';

const VIDEOS_TO_FIND = 4;
const VIDEOS_TO_CHECK = 3;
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
}): Promise<void> {
  await pool.query(
    `insert into clips (candidate_id, youtube_id, title, channel, start_s, end_s, speaker, quote, verdict, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [candidateId, youtubeId, info?.title ?? null, info?.channel ?? null, fields.startS, fields.endS, fields.speaker, fields.quote, fields.verdict, fields.reason],
  );
}

async function findClip(target: ClipTarget): Promise<Outcome> {
  const search = await generateSearchJson(
    buildVideoSearchPrompt({ heroName: target.heroName, story: target.story, counterpart: target.counterpart, max: VIDEOS_TO_FIND }),
    videoSearchSchema(),
  );
  const videos = parseVideoCandidates(search.text, VIDEOS_TO_FIND);

  let checked = 0;
  for (const video of videos) {
    if (checked >= VIDEOS_TO_CHECK) break;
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
    await saveClip(target.candidateId, video.youtubeId, info, {
      startS: moment?.startS ?? null,
      endS: moment?.endS ?? null,
      speaker: moment?.speaker ?? 'unknown',
      quote: moment?.quote ?? null,
      verdict: verdict.ok ? 'ok' : 'rejected',
      reason: verdict.reason ?? moment?.reason ?? null,
    });
    if (verdict.ok) return 'found';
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
