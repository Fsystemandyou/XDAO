/**
 * The times of the stretch for every hero whose videos are known, without a button. A thread has the videos of its
 * best known heroes watched as it goes; everybody else is served here, one hero at a time. The hero the operator
 * has opened comes first, then the rest of his thread, then the newest threads.
 */
import { timecodes } from '@xdao/shared';
import { pool } from '../db';
import { forThread } from '../llm/account';
import { note } from '../threads/journal';
import { videosOff } from './gate';
import { LONGEST_S, watchesNow, watchHero, WatchUnsure } from './watch';

/** Google gives 8 hours of video a day for nothing. What nobody has asked for leaves two of them to the operator. */
const OWN_HOURS = 6;
/** Measured on 25 videos, 19-20.12.2026: the bill is the length, about 92 tokens a second. */
const TOKENS_PER_HOUR = 92 * 3600;
/** A long video costs as much of the day as ten short ones: it is watched only when the operator is looking. */
const OWN_LONGEST_S = 30 * 60;
/** Videos tried for a hero who is open on the screen. The others get one each, so that everybody is served sooner. */
const ASKED_AT_ONCE = 5;

const unwatched = (longest: string) => `exists (
  select 1 from jsonb_array_elements(c.found_videos->'videos') v
   where not c.watched ? (v->>'youtubeId') and coalesce((v->>'durationS')::numeric, 0) <= ${longest})`;
/** The hero has videos and no stretch, and is still of use. */
const WITHOUT_TIMES = `c.status = 'accepted' and c.hidden_at is null and c.posted_at is null
  and jsonb_typeof(c.found_videos->'videos') = 'array' and not jsonb_path_exists(c.watched, '$.*.moment.startS')
  and not exists (select 1 from clips k where k.candidate_id = c.id and k.verdict = 'ok' and k.file_state = 'ready')`;

/** Asked for and not begun yet. An older wish is forgotten: the operator is looking at something else. */
export const ASKED = `(c.watch_asked_at > now() - interval '30 minutes' and c.watch_asked_at > coalesce(c.watch_started_at, '-infinity'))`;

interface Next { id: number; thread_id: number; name: string; story: string; counterpart: string | null; asked: boolean }

async function next(ownToo: boolean): Promise<Next | null> {
  const { rows } = await pool.query<Next>(
    `select c.id, c.thread_id, c.name, c.story, c.counterpart, a.asked
       from candidates c join threads t on t.id = c.thread_id
       cross join lateral (select coalesce(${ASKED}, false) as asked) a
      where t.status in ('done', 'partial') and ${WITHOUT_TIMES}
        and not exists (select 1 from post_jobs j where j.candidate_id = c.id and j.kind = 'clip' and j.state in ('queued', 'running'))
        and ((a.asked and ${unwatched('$1::int')})
             or ($3 and coalesce(c.watch_again_at, '-infinity') < now() and ${unwatched('$2::int')}))
      order by a.asked desc,
               exists (select 1 from candidates n where n.thread_id = c.thread_id and n.watch_asked_at > now() - interval '1 hour') desc,
               (c.post_text is not null) desc, c.thread_id desc, c.fame_score desc nulls last, c.id
      limit 1`,
    [LONGEST_S, OWN_LONGEST_S, ownToo],
  );
  return rows[0] ?? null;
}

async function hoursToday(): Promise<number> {
  const { rows } = await pool.query<{ t: string | null }>(`select sum(input_tokens) as t from llm_calls where provider = 'gemini-video' and created_at > now() - interval '24 hours'`);
  return Number(rows[0]?.t ?? 0) / TOKENS_PER_HOUR;
}

/** One hero. False when there is nobody to serve now, or the service itself is in trouble: the next try is later. */
export async function watchNext(log: (message: string) => void): Promise<boolean> {
  if (!videosOff() || !watchesNow()) return false;
  const c = await next((await hoursToday()) < OWN_HOURS);
  if (!c) return false;
  await pool.query('update candidates set watch_started_at = now(), watch_note = null where id = $1', [c.id]);
  let trouble: string | null = null;
  let ofService = false;
  try {
    const target = { candidateId: c.id, heroName: c.name, story: c.story, counterpart: c.counterpart };
    const found = await forThread(c.thread_id, () => watchHero(target, c.asked ? { atOnce: ASKED_AT_ONCE } : { longestS: OWN_LONGEST_S, atOnce: 1 }));
    if (typeof found === 'object') await note('good', `${c.name}: отрезок ${timecodes(found.startS, found.endS)}`, c.thread_id);
  } catch (err) {
    ofService = !(err instanceof WatchUnsure);
    trouble = err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
    log(`таймкоды: ${c.name}: ${trouble}`);
  }
  await pool.query('update candidates set watch_done_at = now(), watch_again_at = now() + make_interval(hours => $3::int), watch_note = $2 where id = $1', [c.id, trouble, ofService ? 1 : 6]);
  return !ofService;
}

/** The operator has opened a hero without times. One looked at just now is left alone: the answer would be the same. */
export async function askWatch(candidateId: number): Promise<void> {
  await pool.query(
    `update candidates c set watch_asked_at = now()
      where c.id = $1 and ${WITHOUT_TIMES} and ${unwatched('$2::int')}
        and coalesce(c.watch_done_at, '-infinity') < now() - interval '15 minutes' and coalesce(c.watch_started_at, '-infinity') < now() - interval '15 minutes'`,
    [candidateId, LONGEST_S],
  );
}
