/**
 * The tab "Видео": takes a video by a link to a post or as a file, edits it by the operator's settings and keeps the result.
 * The work goes on in the panel's own process, not in the dispatcher: nobody's texts wait behind it. A model is asked only for a hook.
 * Files lie in media/videos for a month.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants, setPriority, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import {
  atSpeed, buildHookPrompt, captionLines, captionsFile, captionWidth, editArgs, editLength, editPreviewArgs, editProblem, editSize, editSoundArgs, HOOK_MAX, HOOK_SECONDS, hookDrawing, hookFramesArgs, hookProblem, hookSchema, hookTimes, parseHookPlan, parsePostUrl, parseProbe,
  parseVideoEdit, parseEditLook, PRESET_NAME_MAX, probeArgs, progressSeconds, shownSize, soundLevels, SOURCE_MAX_S,
  type HookText, type HookTrack, type Segment, type VideoEdit, type VideoItem, type EditLook, type VideosResponse,
} from '@xdao/shared';
import { toolEnv } from '../childenv';
import { fileLength, run } from '../clips/cutter';
import { lastLine } from '../clips/lastline';
import { FONTS } from '../clips/look';
import { OWN_MAX_BYTES, TooBig, writeWhole } from '../clips/own';
import { canHear, hear } from '../clips/speech';
import { logoPath } from '../clips/stylist';
import { config } from '../config';
import { pool } from '../db';
import { killTree } from '../killtree';
import { generateVisionJson, QuotaError, visionConfigured } from '../llm';
import { askBestVideo, askStatus } from '../ours/profile';

const POST_VIDEO_MAX_BYTES = 1024 ** 3;
const FETCH_TIMEOUT_MS = 10 * 60_000;
const MAKE_TIMEOUT_MS = 40 * 60_000;
const PREVIEW_TIMEOUT_MS = 20_000;
const KEPT_MS = 30 * 24 * 3600_000;
/** A file no row speaks of: an upload on its way to the table, or what a closed program left. */
const STRAY_MS = 3 * 3600_000;
const SWEEP_EVERY_MS = 3600_000;
const MAX_RESUMES = 3;
const LIST = 60;

const dir = () => join(config.mediaDir, 'videos');
const pathOf = (name: string) => join(dir(), basename(name));
const log = (text: string) => console.log(`${new Date().toISOString()} [видео] ${text}`);
const drop = (name: string | null) => (name ? rm(pathOf(name), { force: true }).catch(() => undefined) : undefined);

interface HookAsk { ask: string; startS: number; seconds: number; speed: number }
interface Hook { id: string; ask: string; text: HookText; track: HookTrack }

interface Row {
  id: string;
  niche_id: number;
  name: string;
  source_url: string | null;
  file_name: string | null;
  width: number | null;
  height: number | null;
  duration_s: number | null;
  has_audio: boolean;
  hook: Hook | null;
  hook_ask: HookAsk | null;
  work: 'fetch' | 'hook' | 'make' | null;
  running: boolean;
  error: string | null;
  edit: unknown;
  heard: { startS: number; endS: number; segments: Segment[] } | null;
  result_name: string | null;
  result_bytes: string | null;
  result_width: number | null;
  result_height: number | null;
  result_s: number | null;
  made_at: Date | null;
  created_at: Date;
}

const rowOf = async (id: number): Promise<Row | null> => (await pool.query<Row>('select * from videos where id = $1', [id])).rows[0] ?? null;

/* ---------- what is being done now ---------- */

interface Going { kind: 'fetch' | 'hook' | 'make'; stop: AbortController; step: number; percent: number | null }
const going = new Map<number, Going>();
let stopping = false;

class Cancelled extends Error {}

function itemOf(r: Row): VideoItem {
  const now = going.get(Number(r.id));
  return {
    id: Number(r.id),
    name: r.name,
    sourceUrl: r.source_url,
    createdAt: r.created_at.toISOString(),
    source: r.file_name && r.width && r.height && r.duration_s ? { width: r.width, height: r.height, durationS: r.duration_s, hasAudio: r.has_audio } : null,
    work: r.work ? { kind: r.work, running: r.running, step: now?.step ?? 0, percent: now?.percent ?? null } : null,
    error: r.error,
    hook: r.hook && { id: r.hook.id, ask: r.hook.ask, text: r.hook.text, startS: r.hook.track.startS, watchedS: r.hook.track.watchedS },
    edit: parseVideoEdit(r.edit),
    result: r.result_name && r.made_at ? { name: r.result_name, bytes: Number(r.result_bytes), width: r.result_width ?? 0, height: r.result_height ?? 0, durationS: r.result_s ?? 0, madeAt: r.made_at.toISOString() } : null,
  };
}

export async function listVideos(nicheId: number): Promise<VideosResponse> {
  const [videos, presets, niche] = await Promise.all([
    pool.query<Row>('select * from videos where niche_id = $1 order by id desc limit $2', [nicheId, LIST]),
    pool.query<{ id: number; name: string; look: unknown }>('select id, name, look from video_presets where niche_id = $1 order by id', [nicheId]),
    pool.query<{ logo_name: string | null }>('select logo_name from niches where id = $1', [nicheId]),
  ]);
  return {
    videos: videos.rows.map(itemOf),
    presets: presets.rows.flatMap((p) => {
      const look = parseEditLook(p.look);
      return look ? [{ id: p.id, name: p.name, look }] : [];
    }),
    logo: niche.rows[0]?.logo_name ?? null,
    canHear: canHear(),
    canHook: visionConfigured(),
  };
}

/* ---------- the source ---------- */

const newName = () => `src-${Date.now()}-${randomBytes(4).toString('hex')}.video`;

/** What the file is. Throws in the operator's words when it is not a video we can work with. */
async function lookInto(path: string): Promise<{ width: number; height: number; durationS: number; hasAudio: boolean }> {
  const durationS = await fileLength(path);
  const raw = await run(config.ffprobeCommand, probeArgs(path, true), 60_000, 'FFPROBE_COMMAND');
  let json: unknown = null;
  try {
    json = JSON.parse(raw.stdout);
  } catch {
    // Not a video: said below.
  }
  const size = shownSize(json);
  if (durationS === null || !size) throw new Error('Это не видео, или файл повреждён. Подходят MP4, MOV, WebM, MKV, AVI.');
  if (durationS > SOURCE_MAX_S) throw new Error('Ролик длиннее двух часов. Вырежьте нужную часть и загрузите её.');
  const streams = (json as { streams?: { codec_type?: string }[] }).streams ?? [];
  return { ...size, durationS, hasAudio: streams.some((s) => s.codec_type === 'audio') };
}

/** Takes the operator's file. Throws TooBig or an Error with words for the operator. */
export async function addFile(nicheId: number, name: string, body: Readable): Promise<number> {
  await mkdir(dir(), { recursive: true });
  const file = newName();
  await writeWhole(body, pathOf(file), OWN_MAX_BYTES);
  try {
    const is = await lookInto(pathOf(file));
    const { rows } = await pool.query<{ id: string }>(
      'insert into videos (niche_id, name, file_name, width, height, duration_s, has_audio) values ($1, $2, $3, $4, $5, $6, $7) returning id',
      [nicheId, name, file, is.width, is.height, is.durationS, is.hasAudio],
    );
    return Number(rows[0]!.id);
  } catch (err) {
    await drop(file);
    throw err;
  }
}

/** Puts the video of a post into the queue. The same post asked for again opens what is already here. */
export async function addPost(nicheId: number, link: string): Promise<number | null> {
  const post = parsePostUrl(link);
  if (!post) return null;
  const { rows: here } = await pool.query<{ id: string }>('select id from videos where niche_id = $1 and source_url = $2 and (file_name is not null or work is not null) order by id desc limit 1', [nicheId, post.url]);
  if (here[0]) return Number(here[0].id);
  const { rows } = await pool.query<{ id: string }>(`insert into videos (niche_id, name, source_url, work, asked_at) values ($1, $2, $3, 'fetch', now()) returning id`, [nicheId, `@${post.handle}`, post.url]);
  return Number(rows[0]!.id);
}

async function fetchPost(row: Row, now: Going): Promise<void> {
  const url = await askBestVideo(parsePostUrl(row.source_url ?? '')?.postId ?? '');
  await mkdir(dir(), { recursive: true });
  const file = newName();
  const res = await fetch(url, { signal: AbortSignal.any([now.stop.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]), redirect: 'error' });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`X не отдал видео (ответ ${res.status}). Попробуйте позже или загрузите его файлом.`);
  }
  const whole = Number(res.headers.get('content-length') ?? 0);
  let got = 0;
  const counted = Readable.from(
    (async function* () {
      for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
        got += piece.length;
        if (whole > 0) now.percent = Math.min(99, Math.floor((got / whole) * 100));
        yield piece;
      }
    })(),
  );
  try {
    await writeWhole(counted, pathOf(file), POST_VIDEO_MAX_BYTES);
    const is = await lookInto(pathOf(file));
    const { rowCount } = await pool.query(
      `update videos set file_name = $2, width = $3, height = $4, duration_s = $5, has_audio = $6, work = null, running = false, error = null where id = $1 and running and work = 'fetch'`,
      [row.id, file, is.width, is.height, is.durationS, is.hasAudio],
    );
    if (!rowCount) throw new Cancelled();
  } catch (err) {
    await drop(file);
    throw err instanceof TooBig ? new Error('Видео в посте больше 1 ГБ.') : err;
  }
}

/* ---------- thinking up a hook ---------- */

const SOUND_RATE = 8000;

/** Looks at the first seconds and has the model say what to follow and what to write. The operator's settings are not touched. */
async function thinkHook(row: Row, now: Going): Promise<void> {
  const want = row.hook_ask;
  if (!want || !row.file_name || !row.width || !row.height || !row.duration_s) throw new Error('Исходный ролик не найден.');
  const { ask, startS, seconds } = want;
  const watchedS = Math.round(Math.min((seconds * want.speed) / 100, row.duration_s - startS) * 100) / 100;
  const source = { width: row.width, height: row.height };
  const stop = now.stop.signal;
  const post = parsePostUrl(row.source_url ?? '');
  // The text only helps the model: without it the hook is made from the frames.
  const postText = post ? askStatus(post.postId).then((p) => p?.text.slice(0, 1500) ?? null, () => null) : Promise.resolve(null);
  const work = await mkdtemp(join(tmpdir(), 'xdao-video-'));
  try {
    let words: { at: number; to: number; text: string }[] = [];
    let levels: number[] = [];
    if (row.has_audio) {
      const raw = join(work, 'levels.raw');
      // With a margin: the operator may make the video faster afterwards, and the bars also show what is coming.
      await tool(['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-protocol_whitelist', 'file', '-ss', String(startS), '-t', String(watchedS * 2 + 4), '-i', pathOf(row.file_name), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(SOUND_RATE), '-f', 's16le', raw], stop);
      const bytes = await readFile(raw);
      levels = soundLevels(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + Math.floor(bytes.length / 2) * 2)), SOUND_RATE);
      if (canHear()) {
        const sound = join(work, 'sound.wav');
        await tool(editSoundArgs(pathOf(row.file_name), { startS }, watchedS, sound), stop);
        const { segments } = await hear(sound, watchedS, async () => {
          if (stop.aborted) throw new Cancelled();
        }, watchedS);
        words = captionLines(segments, 1).map((w) => ({ at: w.startS, to: w.endS, text: w.text }));
      }
    }
    if (stop.aborted) throw new Cancelled();

    now.step = 1;
    const fontFile = FONTS.find((f) => existsSync(f));
    if (!fontFile) throw new Error('Не найден шрифт для подписи кадров.');
    await tool(hookFramesArgs(pathOf(row.file_name), startS, watchedS, source, fontFile, join(work, 'look%02d.jpg')), stop);
    const names = (await readdir(work)).filter((f) => /^look\d+\.jpg$/.test(f)).sort();
    const times = hookTimes(watchedS).slice(0, names.length);
    if (times.length === 0) throw new Error('Кадры ролика не получились.');
    const frames = await Promise.all(names.slice(0, times.length).map((f) => readFile(join(work, f))));
    const prompt = buildHookPrompt({ ask, times, post: await postText, heard: words.map((w) => w.text).join(' ') });
    let answer: string;
    try {
      answer = (await generateVisionJson(prompt, frames, hookSchema())).text;
    } catch (err) {
      throw new Error(err instanceof QuotaError ? 'Лимит подписки ИИ исчерпан. Хук можно придумать, когда он обновится.' : 'ИИ не ответил. Попробуйте ещё раз.', { cause: err });
    }
    if (stop.aborted) throw new Cancelled();
    const plan = parseHookPlan(answer, times, seconds);
    if (!plan) {
      console.error(`[видео] ${row.id}: ответ ИИ о хуке не подошёл: ${answer.replace(/\s+/g, ' ').slice(0, 300)}`);
      throw new Error('ИИ не нашёл в первых секундах, за кем следить. Подвиньте начало ролика или опишите хук точнее.');
    }
    let said: HookTrack['said'] = null;
    if (plan.text.mode === 'lips') {
      // Only what is really said: the words are put into the mouth of a real person.
      const shown: typeof words = [];
      for (const w of words) if ([...shown, w].map((x) => x.text).join(' ').length <= HOOK_MAX.words) shown.push(w);
      else break;
      if (shown.length === 0) throw new Error('В первых секундах не слышно слов, читать по губам нечего. Подвиньте начало туда, где говорят, или выберите другой хук.');
      plan.text.words = shown.map((w) => w.text).join(' ');
      said = { fromS: shown[0]!.at, toS: shown.at(-1)!.to };
    }
    const hook: Hook = { id: randomBytes(6).toString('hex'), ask, text: plan.text, track: { startS, watchedS, targets: plan.targets, levels, said } };
    const { rowCount } = await pool.query(`update videos set hook = $2::jsonb, work = null, running = false, error = null where id = $1 and running and work = 'hook'`, [row.id, JSON.stringify(hook)]);
    if (!rowCount) throw new Cancelled();
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The drawing of the hook beside the other working files; null when the settings have none. */
async function drawHook(row: Row, edit: VideoEdit, work: string): Promise<{ track: HookTrack; drawing: string } | null> {
  if (!edit.hook || !row.hook) return null;
  const source = { width: row.width!, height: row.height! };
  const drawing = join(work, 'hook.ass');
  await writeFile(drawing, hookDrawing({ text: edit.hook, track: row.hook.track, look: edit, source, size: editSize(edit, source) }, edit.startS), 'utf8');
  return { track: row.hook.track, drawing };
}

/* ---------- making the file ---------- */

/** Runs ffmpeg below the ordinary priority, tells what it prints and closes it when the work is taken back. */
function tool(args: string[], stop: AbortSignal, onOut: (text: string) => void = () => undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(new Cancelled());
    const child = spawn(config.ffmpegCommand, args, { windowsHide: true, env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Then it works at the ordinary priority.
    }
    let said = '';
    let late = false;
    const close = () => killTree(child);
    stop.addEventListener('abort', close, { once: true });
    const timer = setTimeout(() => {
      late = true;
      close();
    }, MAKE_TIMEOUT_MS);
    const over = () => {
      clearTimeout(timer);
      stop.removeEventListener('abort', close);
    };
    child.stdout.setEncoding('utf8').on('data', onOut);
    child.stderr.setEncoding('utf8').on('data', (c: string) => (said = (said + c).slice(-20_000)));
    child.on('error', (err) => {
      over();
      reject(new Error(`Не удалось запустить ffmpeg: ${err.message}`));
    });
    child.on('close', (code) => {
      over();
      if (stop.aborted) reject(new Cancelled());
      else if (late) reject(new Error('Ролик собирался слишком долго и был остановлен. Возьмите отрезок покороче.'));
      else if (code === 0) resolve();
      else reject(new Error(`ffmpeg не собрал ролик: ${lastLine(said) || `код ${code}`}`));
    });
  });
}

async function wordsOf(row: Row, edit: VideoEdit, takenS: number, work: string, now: Going): Promise<Segment[]> {
  const endS = edit.startS + takenS;
  if (row.heard && Math.abs(row.heard.startS - edit.startS) < 0.05 && Math.abs(row.heard.endS - endS) < 0.05) return row.heard.segments;
  const sound = join(work, 'sound.wav');
  await tool(editSoundArgs(pathOf(row.file_name!), edit, takenS, sound), now.stop.signal);
  const { segments } = await hear(sound, takenS, async () => {
    if (now.stop.signal.aborted) throw new Cancelled();
  }, takenS);
  await pool.query('update videos set heard = $2::jsonb where id = $1', [row.id, JSON.stringify({ startS: edit.startS, endS, segments })]);
  return segments;
}

async function logoOf(nicheId: number): Promise<string | null> {
  const { rows } = await pool.query<{ logo_name: string | null }>('select logo_name from niches where id = $1', [nicheId]);
  return rows[0]?.logo_name ? logoPath(rows[0].logo_name) : null;
}

async function make(row: Row, now: Going): Promise<void> {
  const edit = parseVideoEdit(row.edit);
  if (!edit || !row.file_name || !row.width || !row.height || !row.duration_s) throw new Error('Исходный ролик или настройки не найдены.');
  const source = { width: row.width, height: row.height };
  const { takenS, resultS } = editLength(edit, row.duration_s);
  const logo = await logoOf(row.niche_id);
  if (edit.logo !== 'none' && !logo) throw new Error('Сначала загрузите логотип.');
  const work = await mkdtemp(join(tmpdir(), 'xdao-video-'));
  const name = `out-${row.id}-${Date.now()}.mp4`;
  // Under another name until it is whole: a half-made file must not be taken for the result.
  const draft = `${name}.part.mp4`;
  try {
    const segments = edit.subtitles && row.has_audio ? await wordsOf(row, edit, takenS, work, now) : [];
    const size = editSize(edit, source);
    const text = captionsFile(edit, size, resultS, atSpeed(captionLines(segments, captionWidth(size)), edit.speed));
    const captions = text ? join(work, 'text.ass') : null;
    if (captions) await writeFile(captions, text!, 'utf8');

    const hook = await drawHook(row, edit, work);

    now.step = 1;
    now.percent = 0;
    await tool(editArgs({ edit, input: pathOf(row.file_name), source, hasAudio: row.has_audio, resultS, logo, captions, hook }, pathOf(draft)), now.stop.signal, (out) => {
      const at = progressSeconds(out);
      if (at !== null) now.percent = Math.min(99, Math.floor((at / resultS) * 100));
    });
    const probe = parseProbe(JSON.parse((await run(config.ffprobeCommand, probeArgs(pathOf(draft)), 60_000, 'FFPROBE_COMMAND')).stdout || 'null'));
    // A file cut short by a full disk still opens; its length gives it away.
    if (!probe?.hasVideo || Math.abs(probe.durationS - resultS) > 2) throw new Error('Ролик вышел неполным. Попробуйте ещё раз или возьмите другой отрезок.');
    await rename(pathOf(draft), pathOf(name));
    const note = edit.subtitles && segments.length === 0 ? 'Речи в отрезке не нашлось, ролик сделан без субтитров.' : null;
    const { rowCount } = await pool.query(
      `update videos set result_name = $2, result_bytes = $3, result_width = $4, result_height = $5, result_s = $6, made_at = now(), work = null, running = false, error = $7
        where id = $1 and running and work = 'make'`,
      [row.id, name, (await stat(pathOf(name))).size, probe.width, probe.height, probe.durationS, note],
    );
    if (!rowCount) throw new Cancelled();
    await drop(row.result_name);
  } catch (err) {
    await drop(name);
    throw err;
  } finally {
    await drop(draft);
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ---------- what the operator asks for ---------- */

/** Null when the work has been put into the queue, otherwise what to tell the operator. */
export async function askMake(id: number, edit: VideoEdit): Promise<string | null> {
  const row = await rowOf(id);
  if (!row?.file_name || !row.duration_s) return 'Видео не найдено или ещё не загрузилось.';
  if (edit.logo !== 'none' && !(await logoOf(row.niche_id))) return 'Сначала загрузите логотип.';
  if (edit.subtitles && !row.has_audio) return 'В ролике нет звука, субтитры делать не из чего.';
  if (edit.subtitles && !canHear()) return 'Распознавание речи на сервере не установлено, субтитры сделать нельзя.';
  const problem = editProblem(edit, row.duration_s) ?? hookProblem(edit, row.hook?.track ?? null, row.duration_s);
  if (problem) return problem;
  const { rowCount } = await pool.query(`update videos set work = 'make', running = false, asked_at = now(), resumed = 0, error = null, edit = $2::jsonb where id = $1 and work is null`, [id, JSON.stringify(edit)]);
  return rowCount ? null : 'Этот ролик уже делается.';
}

/** Null when the hook is being thought up, otherwise what to tell the operator. */
export async function askHook(id: number, want: HookAsk): Promise<string | null> {
  const row = await rowOf(id);
  if (!row?.file_name || !row.duration_s) return 'Видео не найдено или ещё не загрузилось.';
  if (!visionConfigured()) return 'Смотреть кадры некому: в настройке LLM_ORDER нет claude.';
  if (row.duration_s - want.startS < HOOK_SECONDS.min) return 'После начала осталось меньше трёх секунд ролика: хук не поместится.';
  const { rowCount } = await pool.query(`update videos set work = 'hook', running = false, asked_at = now(), resumed = 0, error = null, hook_ask = $2::jsonb where id = $1 and work is null`, [id, JSON.stringify(want)]);
  return rowCount ? null : 'Этот ролик уже делается.';
}

export async function cancelVideo(id: number): Promise<string | null> {
  const { rows } = await pool.query<{ file_name: string | null }>(`update videos set work = null, running = false, error = case when file_name is null then 'Загрузка отменена.' end where id = $1 and work is not null returning file_name`, [id]);
  going.get(id)?.stop.abort();
  return rows[0] ? null : 'Отменять нечего: работа уже закончена.';
}

export async function removeVideo(id: number): Promise<string | null> {
  const { rows } = await pool.query<{ file_name: string | null; result_name: string | null }>('delete from videos where id = $1 returning file_name, result_name', [id]);
  going.get(id)?.stop.abort();
  if (!rows[0]) return 'Видео уже убрано.';
  // A file still held by a program that is closing is taken by the sweep.
  await drop(rows[0].file_name);
  await drop(rows[0].result_name);
  return null;
}

export async function savePreset(nicheId: number, name: string, look: EditLook): Promise<string | null> {
  const called = name.trim();
  if (!called || called.length > PRESET_NAME_MAX) return `Назовите пресет, до ${PRESET_NAME_MAX} знаков.`;
  await pool.query('insert into video_presets (niche_id, name, look) values ($1, $2, $3::jsonb) on conflict (niche_id, name) do update set look = excluded.look', [nicheId, called, JSON.stringify(look)]);
  return null;
}

export const removePreset = async (id: number): Promise<string | null> => ((await pool.query('delete from video_presets where id = $1', [id])).rowCount ? null : 'Пресет уже убран.');

/** The file to show or to give away. */
export async function videoFile(id: number, which: 'source' | 'result'): Promise<{ path: string; bytes: number; title: string } | null> {
  const row = await rowOf(id);
  const name = which === 'source' ? row?.file_name : row?.result_name;
  if (!row || !name) return null;
  const is = await stat(pathOf(name)).catch(() => null);
  return is && { path: pathOf(name), bytes: is.size, title: row.name };
}

/* ---------- one frame before the file is made ---------- */

let frames: Promise<unknown> = Promise.resolve();
const wantedFrame = new Map<number, object>();

/** One frame with these settings. Frames are made one at a time, and one that a newer question has overtaken is not made at all. */
export function previewVideo(id: number, edit: VideoEdit, atS: number): Promise<Buffer | null> {
  const mine = {};
  wantedFrame.set(id, mine);
  const made = frames.then(() => (wantedFrame.get(id) === mine ? makeFrame(id, edit, atS) : null)).finally(() => wantedFrame.get(id) === mine && wantedFrame.delete(id));
  frames = made.catch(() => undefined);
  return made;
}

async function makeFrame(id: number, edit: VideoEdit, atS: number): Promise<Buffer | null> {
  const row = await rowOf(id);
  if (!row?.file_name || !row.width || !row.height || !row.duration_s) return null;
  const logo = edit.logo === 'none' ? null : await logoOf(row.niche_id);
  const source = { width: row.width, height: row.height };
  const work = await mkdtemp(join(tmpdir(), 'xdao-video-'));
  try {
    const sample = edit.subtitles ? [{ startS: 0, endS: 60, text: 'Здесь будут субтитры' }] : [];
    const text = captionsFile(edit, editSize(edit, source), 60, sample);
    const captions = text ? join(work, 'text.ass') : null;
    if (captions) await writeFile(captions, text!, 'utf8');
    const hook = atS < edit.startS || hookProblem(edit, row.hook?.track ?? null, row.duration_s) ? null : await drawHook(row, edit, work);
    const out = join(work, 'frame.jpg');
    // The very end has no frame to take.
    const at = Math.min(Math.max(0, atS), Math.max(0, row.duration_s - 0.5));
    const done = await run(config.ffmpegCommand, editPreviewArgs({ edit, input: pathOf(row.file_name), source, hasAudio: row.has_audio, resultS: editLength(edit, row.duration_s).resultS, logo, captions, hook }, at, out), PREVIEW_TIMEOUT_MS, 'FFMPEG_COMMAND');
    if (done.code !== 0) {
      console.error(`[видео] кадр ${id}: ${lastLine(done.stderr)}`);
      return null;
    }
    return await readFile(out);
  } catch (err) {
    console.error(`[видео] кадр ${id}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ---------- the queue ---------- */

async function runOne(row: Row, now: Going): Promise<void> {
  const id = Number(row.id);
  const started = Date.now();
  try {
    await { fetch: fetchPost, hook: thinkHook, make }[now.kind](row, now);
    log(`${id}: ${{ fetch: 'загружено', hook: 'хук придуман', make: 'готово' }[now.kind]} за ${Math.round((Date.now() - started) / 1000)} с`);
  } catch (err) {
    // Taken back by the operator, or the panel is closing: the second goes on after the start.
    if (err instanceof Cancelled || now.stop.signal.aborted) return;
    const message = err instanceof Error ? err.message.slice(0, 400) : 'Неизвестная ошибка.';
    console.error(`${new Date().toISOString()} [видео] ${id}: ${message}`);
    await pool.query('update videos set work = null, running = false, error = $2 where id = $1 and running', [id, message]);
  }
}

async function sweep(): Promise<void> {
  await pool.query(`delete from videos where work is null and coalesce(made_at, created_at) < now() - $1 * interval '1 millisecond'`, [KEPT_MS]);
  const files = await readdir(dir()).catch(() => [] as string[]);
  if (files.length === 0) return;
  const { rows } = await pool.query<{ name: string }>('select file_name as name from videos where file_name is not null union select result_name from videos where result_name is not null');
  const used = new Set(rows.map((r) => r.name));
  for (const file of files) {
    const at = used.has(file) ? undefined : (await stat(pathOf(file)).catch(() => null))?.mtimeMs;
    if (at !== undefined && Date.now() - at > STRAY_MS) await drop(file);
  }
}

/** One download, one hook and one file at a time: the processor also serves the panel and cuts clips. */
export async function runVideos(): Promise<void> {
  let sweptAt = 0;
  let recovered = false;
  while (!stopping) {
    try {
      if (!recovered) {
        // "Running" at the start: dropped when the panel was closed. It starts anew, but not for ever.
        await pool.query(
          `update videos set running = false, resumed = resumed + 1,
                  work = case when resumed + 1 >= $1 then null else work end,
                  error = case when resumed + 1 >= $1 then 'Работа несколько раз прерывалась. Запустите её ещё раз.' else error end
            where running`,
          [MAX_RESUMES],
        );
        recovered = true;
      }
      for (const kind of ['fetch', 'hook', 'make'] as const) {
        if ([...going.values()].some((g) => g.kind === kind)) continue;
        const { rows } = await pool.query<Row>(
          `update videos set running = true
            where id = (select id from videos where work = $1 and not running and not (id = any($2::bigint[])) order by asked_at limit 1 for update skip locked)
            returning *`,
          [kind, [...going.keys()]],
        );
        const row = rows[0];
        if (!row) continue;
        const id = Number(row.id);
        const now: Going = { kind, stop: new AbortController(), step: 0, percent: null };
        going.set(id, now);
        void runOne(row, now).catch((err) => console.error('[видео]', err)).finally(() => going.delete(id));
      }
      if (Date.now() - sweptAt > SWEEP_EVERY_MS) {
        sweptAt = Date.now();
        await sweep();
      }
    } catch (err) {
      if (!stopping) console.error(`[видео] очередь: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** The panel is closing: ffmpeg must not go on alone. The rows stay "running", so the work starts anew with the panel. */
export function stopVideos(): void {
  stopping = true;
  for (const g of going.values()) g.stop.abort();
}
