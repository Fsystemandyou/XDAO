/**
 * Which stretch of a video to take, with its times. This server is not given videos by YouTube, so it does not ask:
 * Google's Gemini API opens a public YouTube link itself (a documented ability of it, free for up to 8 hours
 * of video a day) and answers with the times. https://aistudio.google.com/docs/video-understanding
 */
import { buildWatchPrompt, clock, parseWatched, watchSchema, watchUrl, type WatchedMoment } from '@xdao/shared';
import { pool } from '../db';
import { currentThread } from '../llm/account';
import { videoKey } from './videokey';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const mainModel = () => process.env.VIDEO_MODEL?.trim() || 'gemini-3.8-flash';
/**
 * Asked while Google says the main one is overloaded (that is not the limit of the key); it answers in seconds.
 * Tried on 19.12.2026: a stretch it names is right, but it overlooks some. So its "not there" is never kept.
 */
const SPARE_MODEL = 'gemini-3.5-flash-lite';
/** For so long the overloaded one is not asked again: its refusal alone may take a minute. */
const BUSY_MS = 3 * 60_000;
let busyUntil = 0;
const OVERLOADED = 'Главная модель Gemini сейчас перегружена';
/** "Experiencing high demand": says nothing about the video, and may come inside a stream that began well. */
const BUSY = /high demand|overloaded|temporar|unavailable|try again later|internal error/i;
/** A long video takes minutes to watch. */
const TIMEOUT_MS = 285_000;
/** Longer ones eat up the day's free hours, and the model accepts about an hour at its usual quality. */
export const LONGEST_S = 60 * 60;
/** Videos watched for one hero in one go. */
const AT_ONCE = 3;
const REST_MS = 30 * 60_000;

export interface Watched {
  moment: WatchedMoment | null;
  note: string | null;
  at: number;
}

/** The limit of the key is used up for now. */
export class WatchLimit extends Error {
  constructor() {
    super('Бесплатный лимит Gemini на просмотр роликов сейчас исчерпан. Попробуйте позже: он обновляется каждые сутки.');
  }
}

/** The stretch was not found by the spare model, which overlooks some. The videos are worth another look. */
export class WatchUnsure extends Error {
  constructor() {
    super(`${OVERLOADED}, а запасная отрезка не нашла. Попробуйте через несколько минут: главная видит больше.`);
  }
}

export const canWatch = () => videoKey() !== '';

let restUntil = 0;
/** For work nobody has asked for: not while the limit is used up. */
export const watchesNow = () => canWatch() && Date.now() >= restUntil;

interface Reply {
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number };
  error?: { message?: string; status?: string };
}

/** The words of the answer: the last thing the model itself said. */
export function replyText(reply: Reply): string {
  const said = (reply.steps ?? []).filter((s) => s.type === 'model_output');
  return (said.at(-1)?.content ?? []).map((c) => c.text ?? '').join('');
}

/** An answer in pieces, put together into what the same answer would be in one piece. */
export function joinStream(body: string): Reply {
  const reply: Reply = {};
  const said = new Map<number, string>();
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue;
    let event: { event_type?: string; index?: number; step?: { type?: string }; delta?: { type?: string; text?: string }; interaction?: { usage?: Reply['usage'] }; error?: Reply['error'] };
    try {
      event = JSON.parse(line.slice(5));
    } catch {
      continue; // "[DONE]"
    }
    if (event.event_type === 'step.start' && event.step?.type === 'model_output') said.set(event.index ?? 0, '');
    if (event.event_type === 'step.delta' && event.delta?.type === 'text' && said.has(event.index ?? 0)) said.set(event.index ?? 0, said.get(event.index ?? 0)! + (event.delta.text ?? ''));
    if (event.interaction?.usage) reply.usage = event.interaction.usage;
    if (event.error) reply.error = event.error;
  }
  reply.steps = [...said].sort(([a], [b]) => a - b).map(([, text]) => ({ type: 'model_output', content: [{ type: 'text', text }] }));
  return reply;
}

async function note(model: string, status: string, reply: Reply | null, error: string | null): Promise<void> {
  await pool
    .query(`insert into llm_calls (provider, model, purpose, status, error, input_tokens, output_tokens, thread_id) values ('gemini-video', $1, 'clip_watch', $2, $3, $4, $5, $6)`, [
      model, status, error?.slice(0, 500) ?? null, reply?.usage?.total_input_tokens ?? null, reply?.usage?.total_output_tokens ?? null, currentThread(),
    ])
    .catch(() => undefined);
}

/** The key is tried before it is kept. Null when it works. */
export async function keyProblem(key: string): Promise<string | null> {
  const res = await fetch(`${BASE}/models?pageSize=1`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res) return 'Google не ответил. Попробуйте ещё раз.';
  if (res.ok || res.status === 429) return null;
  return 'Google не принял этот ключ. Скопируйте его ещё раз целиком.';
}

/** What the operator reads when the connection itself failed: "fetch failed" tells him nothing. */
function broken(err: unknown, where: string): Error {
  const cause = (err as { cause?: { code?: string } } | null)?.cause?.code;
  console.error(`[ии] отрезок в ролике ${where}: связь с Gemini оборвалась: ${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause})` : ''}`);
  return new Error(err instanceof Error && err.name === 'TimeoutError' ? 'Gemini смотрел ролик слишком долго и не ответил. Попробуйте ещё раз.' : 'Связь с Gemini оборвалась. Нажмите «Найти таймкоды» ещё раз.');
}

type Answer = { text: string } | { unfit: string };

async function ask(youtubeId: string, prompt: string): Promise<{ answer: Answer; spare: boolean }> {
  if (Date.now() >= busyUntil) {
    const answer = await askModel(mainModel(), youtubeId, prompt);
    if (answer !== 'busy') return { answer, spare: false };
    busyUntil = Date.now() + BUSY_MS;
  }
  const answer = await askModel(SPARE_MODEL, youtubeId, prompt);
  if (answer === 'busy') throw new Error(`${OVERLOADED}, запасная тоже. Попробуйте через несколько минут.`);
  return { answer, spare: true };
}

async function askModel(model: string, youtubeId: string, prompt: string): Promise<Answer | 'busy'> {
  const started = Date.now();
  const res = await fetch(`${BASE}/interactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': videoKey(), 'api-revision': '2026-05-20' },
    body: JSON.stringify({
      model,
      store: false,
      // While the model watches, an ordinary request is silent for a minute and more, and such a connection was cut
      // ("fetch failed" after 68 seconds, 19.12.2026). In a stream Google keeps saying that it is there.
      stream: true,
      input: [{ type: 'text', text: prompt }, { type: 'video', uri: watchUrl(youtubeId) }],
      response_format: { type: 'text', mime_type: 'application/json', schema: watchSchema() },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw broken(err, youtubeId);
  });
  // A refusal comes as a list with one thing in it, an answer as the thing itself.
  const body = await res.text().catch((err: unknown) => {
    throw broken(err, youtubeId);
  });
  let reply: Reply;
  try {
    const json = JSON.parse(body) as Reply | Reply[];
    reply = (Array.isArray(json) ? json[0] : json) ?? {};
  } catch {
    reply = joinStream(body);
  }
  const said = reply.error?.message ?? (res.ok ? '' : `HTTP ${res.status}`);
  const log = (outcome: string) => console.log(`${new Date().toISOString()} [ии] отрезок в ролике · ${model} · ${outcome} за ${Math.round((Date.now() - started) / 1000)} с`);
  if (res.status === 429) {
    log(`лимит исчерпан: ${said.replace(/\s+/g, ' ').slice(0, 220)}`);
    await note(model, 'quota', reply, said);
    throw new WatchLimit();
  }
  const text = replyText(reply);
  if (!res.ok || !text) {
    log(`не ответил: ${said.replace(/\s+/g, ' ').slice(0, 220)}`);
    await note(model, res.ok && !said ? 'empty' : 'error', reply, said);
    if (res.status === 401 || res.status === 403 || /api[ _]key/i.test(said)) throw new Error('Google не принял ключ Gemini. Вставьте новый во вкладке «Сбор».');
    if (res.status >= 500 || BUSY.test(said)) return 'busy';
    // Only trouble with this very video is written down against it: a request Google does not understand says nothing about the video.
    if (!res.ok && (!/video|ur[li]|fetch|youtube|permission|too long|token count/i.test(said) || /unknown|field|parameter|schema|model/i.test(said))) throw new Error(`Gemini отказал: ${said.slice(0, 200)}`);
    return { unfit: 'Gemini не смог открыть этот ролик.' };
  }
  log('ответил');
  await note(model, 'ok', reply, null);
  return { text };
}

export interface WatchTarget {
  candidateId: number;
  heroName: string;
  story: string;
  counterpart: string | null;
  dropped?: () => Promise<boolean>;
}
interface Video { youtubeId: string; title: string | null; durationS?: number | null }

/** One at a time, whoever asks: the free limit counts every minute too. */
let line: Promise<unknown> = Promise.resolve();

async function watchOne(target: WatchTarget, video: Video, action: string | null): Promise<Watched & { unsure: boolean }> {
  const turn = line.then(() => ask(video.youtubeId, buildWatchPrompt({ ...target, action, title: video.title })));
  line = turn.catch(() => undefined);
  const { answer, spare } = await turn;
  const read = 'unfit' in answer ? { moment: null, note: answer.unfit } : parseWatched(answer.text, video.durationS ?? null);
  const watched: Watched = { moment: read.moment, note: read.moment ? null : read.note, at: Date.now() };
  const unsure = spare && !watched.moment;
  if (!unsure) await pool.query('update candidates set watched = watched || $2::jsonb where id = $1', [target.candidateId, JSON.stringify({ [video.youtubeId]: watched })]);
  const m = watched.moment;
  console.log(`[клипы] ${target.heroName}, ${video.youtubeId}: ${m ? `отрезок ${clock(m.startS)}–${clock(m.endS)}` : watched.note}`);
  return { ...watched, unsure };
}

/**
 * Watches the hero's videos in order, the likeliest first, until one of them has the stretch. Those watched before are passed over.
 * 'nothing-left' = every video has been watched already.
 */
export async function watchHero(target: WatchTarget, { longestS = LONGEST_S, atOnce = AT_ONCE } = {}): Promise<WatchedMoment | 'none' | 'nothing-left'> {
  const { rows } = await pool.query<{ videos: Video[] | null; action: string | null; watched: Record<string, Watched> }>(
    `select found_videos->'videos' as videos, found_videos->>'action' as action, watched from candidates where id = $1`,
    [target.candidateId],
  );
  const r = rows[0];
  const left = (r?.videos ?? []).filter((v) => !r!.watched[v.youtubeId] && (v.durationS ?? 0) <= longestS).slice(0, atOnce);
  if (left.length === 0) return 'nothing-left';
  let unsure = false;
  try {
    for (const video of left) {
      if (await target.dropped?.()) return 'none';
      const seen = await watchOne(target, video, r!.action);
      if (seen.moment) return seen.moment;
      unsure ||= seen.unsure;
    }
    if (unsure) throw new WatchUnsure();
    return 'none';
  } catch (err) {
    if (err instanceof WatchLimit) restUntil = Date.now() + REST_MS;
    throw err;
  }
}

/** The one video the operator has named. It joins the hero's list, so that its times are seen there. */
export async function watchLink(target: WatchTarget, video: Video & { channel: string | null }): Promise<Watched> {
  const { rows } = await pool.query<{ action: string | null }>(`select found_videos->>'action' as action from candidates where id = $1`, [target.candidateId]);
  const { unsure, ...watched } = await watchOne(target, video, rows[0]?.action ?? null);
  if (unsure) throw new WatchUnsure();
  await pool.query(
    `update candidates set found_videos = jsonb_set(coalesce(found_videos, '{"at": 0, "web": true, "done": true, "action": null, "videos": []}'::jsonb), '{videos}', $2::jsonb || coalesce(found_videos->'videos', '[]'::jsonb))
      where id = $1 and not (coalesce(found_videos->'videos', '[]'::jsonb) @> $3::jsonb)`,
    [target.candidateId, JSON.stringify([{ youtubeId: video.youtubeId, title: video.title, channel: video.channel, why: null }]), JSON.stringify([{ youtubeId: video.youtubeId }])],
  );
  return watched;
}
