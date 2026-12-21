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
  parseVideoEdit, parseEditLook, PRESET_NAME_MAX, probeArgs, watchUrl, youtubeCutArgs, progressSeconds, shownSize, soundLevels, SOURCE_MAX_S,
  type BioPerson, bioConcat, englishApply, englishAsk, type OnVideo, bioCopyArgs, bioMuxArgs, bioPerson, bioPieces, bioPlan, bioRanges, bioRangesText, keyframeArgs, readKeyframes,
  clock, editProblem as stretchProblem, faceHookText, HOOK_SECONDS as HOOK_S, lookOf, JOIN_MAX, joinArgs, joinList, joinPartArgs, joinTarget, linkArgs, partArgs, partKind, partsOf, parseVideoSite, PLAIN_EDIT, readHeight, sameKind,
  type HelperState, type HookText, type HookTrack, type PartKind, type Segment, type Stretch, type VideoEdit, type VideoItem, type EditLook, type VideosResponse, type WorkKind, type YoutubeCut,
} from '@xdao/shared';
import { toolEnv } from '../childenv';
import { hasCookies, withCookies } from '../clips/cookies';
import { fileLength, run } from '../clips/cutter';
import { youtube, youtubeState } from '../clips/gate';
import { lastLine } from '../clips/lastline';
import { FONTS } from '../clips/look';
import { OWN_MAX_BYTES, TooBig, writeWhole } from '../clips/own';
import { canHear, hear } from '../clips/speech';
import { logoPath } from '../clips/stylist';
import { config } from '../config';
import { pool } from '../db';
import { killTree } from '../killtree';
import { generateJson, generateVisionJson, QuotaError, visionConfigured } from '../llm';
import { askBestVideo, askStatus } from '../ours/profile';
import { canFace, findFaces } from './faces';
import { canBioScan, HudStopped, runHud } from './hud';
import type { ZipEntry } from './zip';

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

export const dir = () => join(config.mediaDir, 'videos');
export const pathOf = (name: string) => join(dir(), basename(name));
const log = (text: string) => console.log(`${new Date().toISOString()} [видео] ${text}`);
export const drop = (name: string | null) => (name ? rm(pathOf(name), { force: true }).catch(() => undefined) : undefined);

/** `face`: Face Scan, the faces found by the detector instead of a model's look. `make`: the video is made with the hook right after. */
interface HookAsk { ask: string; startS: number; seconds: number; speed: number; face?: boolean; make?: boolean }
interface Hook { id: string; ask: string; text: HookText; track: HookTrack }

interface Row {
  id: string;
  niche_id: number;
  name: string;
  source_url: string | null;
  cut: YoutubeCut | null;
  part_of: string | null;
  task: unknown;
  file_name: string | null;
  width: number | null;
  height: number | null;
  duration_s: number | null;
  has_audio: boolean;
  hook: Hook | null;
  hook_ask: HookAsk | null;
  work: WorkKind | null;
  running: boolean;
  error: string | null;
  edit: unknown;
  heard: { startS: number; endS: number; segments: Segment[]; language?: string | null } | null;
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

interface Going { kind: WorkKind; stop: AbortController; step: number; percent: number | null }
const going = new Map<number, Going>();
let stopping = false;

class Cancelled extends Error {}

function itemOf(r: Row): VideoItem {
  const now = going.get(Number(r.id));
  return {
    id: Number(r.id),
    name: r.name,
    sourceUrl: r.source_url,
    cut: r.cut,
    partOf: r.part_of === null ? null : Number(r.part_of),
    createdAt: r.created_at.toISOString(),
    source: r.file_name && r.width && r.height && r.duration_s ? { width: r.width, height: r.height, durationS: r.duration_s, hasAudio: r.has_audio } : null,
    work: r.work ? { kind: r.work, running: r.running, step: now?.step ?? 0, percent: now?.percent ?? null } : null,
    error: r.error,
    hook: r.hook && { id: r.hook.id, ask: r.hook.ask, text: r.hook.text, startS: r.hook.track.startS, watchedS: r.hook.track.watchedS },
    edit: parseVideoEdit(r.edit),
    result: r.result_name && r.made_at ? { name: r.result_name, bytes: Number(r.result_bytes), width: r.result_width ?? 0, height: r.result_height ?? 0, durationS: r.result_s ?? 0, madeAt: r.made_at.toISOString() } : null,
  };
}

export async function listVideos(nicheId: number, helper: HelperState): Promise<VideosResponse> {
  const [videos, presets, niche] = await Promise.all([
    // The newest videos and the parts cut from them: a part is shown under its video, not in the list.
    pool.query<Row>(
      `with top as (select * from videos where niche_id = $1 and part_of is null order by id desc limit $2)
       select * from top union all (select * from videos where part_of in (select id from top) order by id limit 2000)`,
      [nicheId, LIST],
    ),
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
    helper,
    canHear: canHear(),
    canHook: visionConfigured(),
    canFace: canFace(),
    canBioScan: canBioScan(),
  };
}

/* ---------- the source ---------- */

export const newName = () => `src-${Date.now()}-${randomBytes(4).toString('hex')}.video`;

/** What the file is. Throws in the operator's words when it is not a video we can work with. */
export async function lookInto(path: string): Promise<{ width: number; height: number; durationS: number; hasAudio: boolean }> {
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

/* ---------- a stretch of YouTube, fetched by the server with the cookies of an account ---------- */

const AWAY_TIMEOUT_MS = 15 * 60_000;
/** yt-dlp joins the picture and the sound with this ffmpeg when it is not simply on the path. */
const ffmpegLocation = () => (/[\\/]/.test(config.ffmpegCommand) ? config.ffmpegCommand : undefined);

/** The server fetches from YouTube itself when it has the cookies, and YouTube is not being left alone just now. */
export const serverFetchesYoutube = () => hasCookies() && youtubeState().state !== 'rests';

async function fetchAway(row: Row, _now: Going): Promise<void> {
  const cut = row.cut;
  if (!cut) throw new Error('Не знаю, какой отрезок качать.');
  const work = await mkdtemp(join(tmpdir(), 'xdao-away-'));
  try {
    // XDAO_VIDEO_PAGE: a stand-in for YouTube in tests.
    const url = process.env.XDAO_VIDEO_PAGE ? `${process.env.XDAO_VIDEO_PAGE}${cut.youtubeId}` : watchUrl(cut.youtubeId);
    const got = await youtube.through(() => withCookies((cookies) => run(
      config.ytdlpCommand,
      ['--ignore-config', ...cookies, ...(config.ytdlpJsRuntime ? ['--js-runtimes', `deno:${config.ytdlpJsRuntime}`] : []), ...youtubeCutArgs(cut, url, join(work, 'video.%(ext)s'), ffmpegLocation())],
      AWAY_TIMEOUT_MS,
      'YTDLP_COMMAND',
    )));
    if (!existsSync(join(work, 'video.mp4'))) throw new Error(whyNotHere(`${got.stderr}\n${got.stdout}`));
    await settle(row, 'away', join(work, 'video.mp4'));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** A downloaded file becomes the video of the row, unless the operator took the work back meanwhile. */
async function settle(row: Row, kind: WorkKind, downloaded: string): Promise<void> {
  await mkdir(dir(), { recursive: true });
  const file = newName();
  await rename(downloaded, pathOf(file));
  try {
    const is = await lookInto(pathOf(file));
    const { rowCount } = await pool.query(
      `update videos set file_name = $2, width = $3, height = $4, duration_s = $5, has_audio = $6, work = null, running = false, resumed = 0, error = null, task = null where id = $1 and running and work = $7`,
      [row.id, file, is.width, is.height, is.durationS, is.hasAudio, kind],
    );
    if (!rowCount) throw new Cancelled();
  } catch (err) {
    await drop(file);
    throw err;
  }
}

/* ---------- a video from another site: TikTok, Instagram, VK and the like ---------- */

/** The same link asked for again opens what is already here. */
export async function addLink(nicheId: number, url: string, site: string, height: number): Promise<number> {
  const { rows: here } = await pool.query<{ id: string }>('select id from videos where niche_id = $1 and source_url = $2 and (file_name is not null or work is not null) order by id desc limit 1', [nicheId, url]);
  if (here[0]) return Number(here[0].id);
  const tail = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  const { rows } = await pool.query<{ id: string }>(
    `insert into videos (niche_id, name, source_url, task, work, asked_at) values ($1, $2, $3, $4::jsonb, 'link', now()) returning id`,
    [nicheId, `${site}${tail ? ` ${tail.slice(0, 40)}` : ''}`, url, JSON.stringify({ height })],
  );
  return Number(rows[0]!.id);
}

async function fetchLink(row: Row, _now: Going): Promise<void> {
  const site = parseVideoSite(row.source_url ?? '');
  if (!site) throw new Error('Ссылка не подходит.');
  const work = await mkdtemp(join(tmpdir(), 'xdao-link-'));
  try {
    const got = await run(config.ytdlpCommand, ['--ignore-config', ...linkArgs(site.url, readHeight((row.task as { height?: unknown } | null)?.height), join(work, 'video.%(ext)s'), ffmpegLocation())], AWAY_TIMEOUT_MS, 'YTDLP_COMMAND');
    if (!existsSync(join(work, 'video.mp4'))) throw new Error(whyNotThere(site.site, `${got.stderr}\n${got.stdout}`));
    await settle(row, 'link', join(work, 'video.mp4'));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function whyNotThere(site: string, said: string): string {
  if (/log ?in|sign ?in|cookies|private|registered users|authentication/i.test(said)) return `${site} отдаёт этот ролик только после входа в аккаунт. Скачайте его в браузере и загрузите файлом.`;
  if (/does not pass filter|larger than max-filesize|File is larger/i.test(said)) return 'Ролик длиннее двух часов или больше 2 ГБ.';
  if (/Unsupported URL|no video|There is no video/i.test(said)) return 'По этой ссылке нет видео.';
  const words = (lastLine(said.split('\n').filter((l) => /ERROR/.test(l)).join('\n') || said) || '').replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*)?/s, '').slice(0, 200);
  return words ? `Ролик не скачался: ${words}` : 'Ролик не скачался.';
}

/** What yt-dlp said here, in words. */
function whyNotHere(said: string): string {
  if (/not a bot|sign in to confirm|HTTP Error 429/i.test(said)) return 'YouTube не отдаёт ролик и просит войти: cookies устарели. Загрузите их заново во вкладке «Видео».';
  if (/confirm your age|age.restricted/i.test(said)) return 'Ролик с ограничением по возрасту: в аккаунте из cookies он не открывается.';
  if (/private|unavailable|removed|members.only/i.test(said)) return 'Ролик закрыт или удалён.';
  if (/does not pass filter|larger than max-filesize|File is larger/i.test(said)) return 'Ролик длиннее двух часов или больше 2 ГБ: впишите таймкоды отрезка.';
  const words = (lastLine(said.split('\n').filter((l) => /ERROR/.test(l)).join('\n') || said) || '').replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*)?/s, '').slice(0, 200);
  return words ? `Ролик не скачался: ${words}` : 'Ролик не скачался.';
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
      if (canHear() && !want.face) {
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
    if (want.face) {
      const found = await findFaces(pathOf(row.file_name), startS, watchedS, source, stop);
      if (stop.aborted) throw new Cancelled();
      if (found.targets.length === 0) {
        // A part with nobody in its first seconds is still made, only without the scan.
        if (want.make) return await keepHook(row, null, true);
        throw new Error('В первых секундах не нашлось лица крупнее мелкого. Подвиньте начало туда, где лицо видно.');
      }
      const text = faceHookText(seconds, { faces: found.targets.length, score: found.score, levels });
      return await keepHook(row, { id: randomBytes(6).toString('hex'), ask: 'Face Scan', text, track: { startS, watchedS, targets: found.targets, levels, said: null, face: true } }, Boolean(want.make));
    }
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
    await keepHook(row, hook, false);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Keeps a hook thought up; with `make` the video goes on to be made with it (without it, when there is none). */
async function keepHook(row: Row, hook: Hook | null, make: boolean): Promise<void> {
  const { rowCount } = await pool.query(
    `update videos set hook = coalesce($2::jsonb, hook), running = false, error = null, resumed = 0,
            work = case when $3 then 'make' end, asked_at = case when $3 then now() else asked_at end,
            edit = case when $3 and $2::jsonb is not null and edit is not null then jsonb_set(edit, '{hook}', $2::jsonb -> 'text') else edit end
      where id = $1 and running and work = 'hook'`,
    [row.id, hook && JSON.stringify(hook), make],
  );
  if (!rowCount) throw new Cancelled();
}

/** The drawing of the hook beside the other working files; null when the settings have none. */
async function drawHook(row: Row, edit: VideoEdit, work: string, labels?: string[]): Promise<{ track: HookTrack; drawing: string } | null> {
  if (!edit.hook || !row.hook) return null;
  const source = { width: row.width!, height: row.height! };
  const drawing = join(work, 'hook.ass');
  const track = labels ? { ...row.hook.track, targets: row.hook.track.targets.map((t, i) => ({ ...t, label: labels[i] ?? t.label })) } : row.hook.track;
  await writeFile(drawing, hookDrawing({ text: edit.hook, track, look: edit, source, size: editSize(edit, source) }, edit.startS), 'utf8');
  return { track: row.hook.track, drawing };
}

/** What the video will show in words, in English: the operator's settings stay as they were typed. */
async function inEnglish(row: Row, edit: VideoEdit, segments: Segment[]): Promise<{ edit: VideoEdit; labels: string[]; segments: Segment[] }> {
  const labels = row.hook?.track.targets.map((t) => t.label) ?? [];
  const words: OnVideo = { title: edit.title, hook: edit.hook, labels, segments };
  const spoken = row.heard?.language ?? null;
  const ask = englishAsk(words, spoken);
  if (!ask) return { edit, labels, segments };
  let answer: string;
  try {
    answer = (await generateJson(ask.prompt, ask.schema, 'video_english')).text;
  } catch (err) {
    throw new Error(`На видео идёт только английский, а перевести не удалось: ${err instanceof Error ? err.message : String(err)}`);
  }
  const done = englishApply(words, spoken, answer);
  if (typeof done === 'string') throw new Error(`На видео идёт только английский. ${done} Попробуйте ещё раз.`);
  return { edit: { ...edit, title: done.title, hook: done.hook }, labels: done.labels, segments: done.segments };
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
  const { segments, language } = await hear(sound, takenS, async () => {
    if (now.stop.signal.aborted) throw new Cancelled();
  }, takenS);
  const heard = { startS: edit.startS, endS, segments, language };
  await pool.query('update videos set heard = $2::jsonb where id = $1', [row.id, JSON.stringify(heard)]);
  row.heard = heard;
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
    const heard = edit.subtitles && row.has_audio ? await wordsOf(row, edit, takenS, work, now) : [];
    // Only English goes on the picture: the title, the hook and the subtitles are translated here when they are not.
    const english = await inEnglish(row, edit, heard);
    const size = editSize(edit, source);
    const text = captionsFile(english.edit, size, resultS, atSpeed(captionLines(english.segments, captionWidth(size)), edit.speed));
    const captions = text ? join(work, 'text.ass') : null;
    if (captions) await writeFile(captions, text!, 'utf8');

    const hook = await drawHook(row, english.edit, work, english.labels);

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
    const note = edit.subtitles && heard.length === 0 ? 'Речи в отрезке не нашлось, ролик сделан без субтитров.' : null;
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

/* ---------- parts of a video ---------- */

interface SplitTask { ranges: Stretch[]; look: EditLook | null; done: number; face?: boolean }

function readSplit(raw: unknown): SplitTask | null {
  const t = raw as Partial<SplitTask> | null;
  if (!t || !Array.isArray(t.ranges) || typeof t.done !== 'number') return null;
  const ranges = t.ranges.filter((r): r is Stretch => typeof r?.startS === 'number' && typeof r?.endS === 'number' && r.endS > r.startS);
  if (ranges.length !== t.ranges.length) return null;
  return { ranges, look: t.look ? parseEditLook(t.look) : null, done: t.done, face: t.face === true };
}

/** The settings a part is made with: the whole part, the chosen look. */
const partEdit = (look: EditLook): VideoEdit => ({ ...PLAIN_EDIT, ...look, startS: 0, endS: null, title: '', hook: null });

/** Null when the cutting has been put into the queue, otherwise what to tell the operator. */
export async function askSplit(id: number, stretches: { startS: number; endS: number | null }[], look: EditLook | null, face = false): Promise<string | null> {
  const row = await rowOf(id);
  if (!row?.file_name || !row.duration_s) return 'Видео не найдено или ещё не загрузилось.';
  const ranges = partsOf(stretches, row.duration_s);
  if (typeof ranges === 'string') return ranges;
  if (look) {
    if (look.logo !== 'none' && !(await logoOf(row.niche_id))) return 'Сначала загрузите логотип или выберите обработку без него.';
    if (look.subtitles && (!row.has_audio || !canHear())) return 'Субтитры к частям сделать не из чего: в ролике нет звука или распознавание речи не установлено.';
    for (const r of ranges) {
      const problem = stretchProblem(partEdit(look), r.endS - r.startS);
      if (problem) return `С этой обработкой: ${problem}`;
    }
  }
  if (face && !canFace()) return 'Детектор лиц не установлен на сервере.';
  if (face && look && look.fit === 'blur' && look.frame !== 'source') return 'Face Scan не ставится на кадр с размытым фоном. Выберите обработку с обрезкой кадра.';
  const task: SplitTask = { ranges, look, done: 0, face };
  const { rowCount } = await pool.query(`update videos set work = 'split', running = false, asked_at = now(), resumed = 0, error = null, task = $2::jsonb where id = $1 and work is null`, [id, JSON.stringify(task)]);
  return rowCount ? null : 'Этот ролик уже делается.';
}

/** Each part is a video of its own, kept under this one. After a restart the cutting goes on from the next part. */
async function splitVideo(row: Row, now: Going): Promise<void> {
  const task = readSplit(row.task);
  if (!task || !row.file_name || !row.duration_s) throw new Error('Исходный ролик или части не найдены.');
  const lengths = task.ranges.map((r) => r.endS - r.startS);
  const total = lengths.reduce((a, b) => a + b, 0);
  let before = lengths.slice(0, task.done).reduce((a, b) => a + b, 0);
  const n = task.ranges.length;
  await mkdir(dir(), { recursive: true });
  for (let i = task.done; i < n; i++) {
    const part = task.ranges[i]!;
    const file = newName();
    try {
      await tool(partArgs(pathOf(row.file_name), part, row.has_audio, pathOf(file)), now.stop.signal, (out) => {
        const at = progressSeconds(out);
        if (at !== null) now.percent = Math.min(99, Math.floor(((before + at) / total) * 100));
      });
      const is = await lookInto(pathOf(file));
      // Face Scan needs a few seconds of the part: a shorter one is made without it.
      const look = task.look ?? (task.face ? lookOf(PLAIN_EDIT) : null);
      const edit = look ? partEdit(look) : null;
      const scanS = edit ? Math.min(5, Math.floor(((part.endS - part.startS) * 100) / edit.speed)) : 0;
      const scan = task.face && edit && scanS >= HOOK_S.min ? { ask: 'Face Scan', startS: 0, seconds: scanS, speed: edit.speed, face: true, make: true } : null;
      const client = await pool.connect();
      try {
        await client.query('begin');
        const { rowCount } = await client.query(`update videos set task = jsonb_set(task, '{done}', to_jsonb($2::int)) where id = $1 and running and work = 'split'`, [row.id, i + 1]);
        if (!rowCount) throw new Cancelled();
        await client.query(
          `insert into videos (niche_id, name, part_of, file_name, width, height, duration_s, has_audio, edit, work, asked_at, hook_ask)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::text, case when $10::text is null then null else now() end, $11::jsonb)`,
          [row.niche_id, `${row.name} · ${i + 1}/${n} (${clock(Math.floor(part.startS))}-${clock(Math.ceil(part.endS))})`, row.id, file, is.width, is.height, is.durationS, is.hasAudio, edit && JSON.stringify(edit), scan ? 'hook' : edit ? 'make' : null, scan && JSON.stringify(scan)],
        );
        await client.query('commit');
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      await drop(file);
      throw err;
    }
    before += lengths[i]!;
  }
  const { rowCount } = await pool.query(`update videos set work = null, running = false, error = null, task = null where id = $1 and running and work = 'split'`, [row.id]);
  if (!rowCount) throw new Cancelled();
}

/** The parts as they are now: a made part gives its result, the rest their own file. */
export async function partsZip(id: number): Promise<{ title: string; entries: ZipEntry[] } | null> {
  const parent = await rowOf(id);
  if (!parent) return null;
  const { rows } = await pool.query<Row>('select * from videos where part_of = $1 and file_name is not null order by id', [id]);
  const entries: ZipEntry[] = [];
  for (const [i, r] of rows.entries()) {
    const name = r.result_name ?? r.file_name!;
    const is = await stat(pathOf(name)).catch(() => null);
    if (is) entries.push({ name: `${String(i + 1).padStart(2, '0')} ${r.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').slice(0, 100)}.mp4`, path: pathOf(name), bytes: is.size });
  }
  return entries.length ? { title: parent.name, entries } : null;
}

/* ---------- several videos joined into one ---------- */

/** The new video's number, or what to tell the operator. */
export async function askJoin(nicheId: number, ids: number[]): Promise<number | string> {
  if (ids.length < 2) return 'Отметьте хотя бы два ролика.';
  if (ids.length > JOIN_MAX) return `Не больше ${JOIN_MAX} роликов за раз.`;
  if (new Set(ids).size !== ids.length) return 'Один ролик отмечен дважды.';
  const { rows } = await pool.query<Row>('select * from videos where niche_id = $1 and id = any($2::bigint[])', [nicheId, ids]);
  if (rows.length !== ids.length) return 'Часть роликов уже убрана.';
  if (rows.some((r) => !r.file_name)) return 'Один из роликов ещё не загрузился.';
  const total = rows.reduce((s, r) => s + ((r.result_name ? r.result_s : r.duration_s) ?? 0), 0);
  if (total > SOURCE_MAX_S) return 'Вместе выйдет длиннее двух часов.';
  const first = rows.find((r) => Number(r.id) === ids[0])!;
  const { rows: made } = await pool.query<{ id: string }>(
    `insert into videos (niche_id, name, task, work, asked_at) values ($1, $2, $3::jsonb, 'join', now()) returning id`,
    [nicheId, `Склейка: ${first.name.slice(0, 60)} + ещё ${ids.length - 1}`, JSON.stringify({ ids })],
  );
  return Number(made[0]!.id);
}

/** In the order chosen. Files alike are joined as they are; otherwise each is brought to the first one's size and frame rate. */
async function joinVideos(row: Row, now: Going): Promise<void> {
  const ids = (row.task as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || !ids.every((i) => Number.isInteger(i))) throw new Error('Не знаю, что склеивать.');
  const { rows } = await pool.query<Row>('select * from videos where niche_id = $1 and id = any($2::bigint[])', [row.niche_id, ids]);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const inputs: { path: string; durationS: number; hasAudio: boolean; kind: PartKind }[] = [];
  for (const id of ids as number[]) {
    const r = byId.get(id);
    const name = r?.result_name ?? r?.file_name;
    if (!r || !name || !existsSync(pathOf(name))) throw new Error(`Ролик №${id} уже убран.`);
    const json: unknown = JSON.parse((await run(config.ffprobeCommand, probeArgs(pathOf(name), true), 60_000, 'FFPROBE_COMMAND')).stdout || 'null');
    const probe = parseProbe(json);
    const kind = partKind(json);
    if (!probe || !kind) throw new Error(`«${r.name}»: файл не читается.`);
    inputs.push({ path: pathOf(name), durationS: probe.durationS, hasAudio: probe.hasAudio, kind });
  }
  const total = inputs.reduce((s, i) => s + i.durationS, 0);
  const work = await mkdtemp(join(tmpdir(), 'xdao-join-'));
  await mkdir(dir(), { recursive: true });
  const file = newName();
  try {
    let files = inputs.map((i) => i.path);
    if (!sameKind(inputs.map((i) => i.kind))) {
      const target = joinTarget(inputs[0]!.kind);
      files = [];
      let before = 0;
      for (const [i, part] of inputs.entries()) {
        const out = join(work, `part${i}.mp4`);
        await tool(joinPartArgs(part.path, target, part.hasAudio, part.durationS, out), now.stop.signal, (o) => {
          const at = progressSeconds(o);
          if (at !== null) now.percent = Math.min(99, Math.floor(((before + at) / total) * 100));
        });
        files.push(out);
        before += part.durationS;
      }
    }
    now.step = 1;
    now.percent = 0;
    const list = join(work, 'list.txt');
    await writeFile(list, joinList(files), 'utf8');
    await tool(joinArgs(list, pathOf(file)), now.stop.signal, (o) => {
      const at = progressSeconds(o);
      if (at !== null) now.percent = Math.min(99, Math.floor((at / total) * 100));
    });
    const is = await lookInto(pathOf(file));
    if (Math.abs(is.durationS - total) > 2 + inputs.length * 0.2) throw new Error('Склейка вышла неполной. Попробуйте ещё раз.');
    const { rowCount } = await pool.query(
      `update videos set file_name = $2, width = $3, height = $4, duration_s = $5, has_audio = $6, work = null, running = false, error = null, task = null where id = $1 and running and work = 'join'`,
      [row.id, file, is.width, is.height, is.durationS, is.hasAudio],
    );
    if (!rowCount) throw new Cancelled();
  } catch (err) {
    await drop(file);
    throw err;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The file whose sound is asked for as MP3, or why there is none. */
export async function soundOf(id: number, which: 'source' | 'result'): Promise<{ path: string; title: string } | string> {
  const row = await rowOf(id);
  const name = which === 'source' ? row?.file_name : row?.result_name;
  if (!row || !name || !existsSync(pathOf(name))) return 'Видео не найдено.';
  if (!row.has_audio || (which === 'result' && parseVideoEdit(row.edit)?.volume === 0)) return 'В ролике нет звука.';
  return { path: pathOf(name), title: row.name };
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
  if (want.face ? !canFace() : !visionConfigured()) return want.face ? 'Детектор лиц не установлен на сервере.' : 'Смотреть кадры некому: в настройке LLM_ORDER нет claude.';
  if (row.duration_s - want.startS < HOOK_SECONDS.min) return 'После начала осталось меньше трёх секунд ролика: хук не поместится.';
  const { rowCount } = await pool.query(`update videos set work = 'hook', running = false, asked_at = now(), resumed = 0, error = null, hook_ask = $2::jsonb where id = $1 and work is null`, [id, JSON.stringify(want)]);
  return rowCount ? null : 'Этот ролик уже делается.';
}

export async function cancelVideo(id: number): Promise<string | null> {
  // A cut stopped halfway keeps the parts already made.
  const { rows } = await pool.query<{ file_name: string | null }>(
    `update videos set work = null, running = false, task = null,
            error = case when file_name is null then (case when work = 'join' then 'Склейка отменена.' else 'Загрузка отменена.' end) end
      where id = $1 and work is not null returning file_name`,
    [id],
  );
  going.get(id)?.stop.abort();
  return rows[0] ? null : 'Отменять нечего: работа уже закончена.';
}

/**
 * Back to the source as it came: the made video, the hook and the settings go, the source and its parts stay.
 * Not while a work runs on it: the work would write its result over the reset.
 */
export async function resetVideo(id: number): Promise<string | null> {
  const { rows } = await pool.query<{ result_name: string | null }>(
    `with old as (select id, result_name from videos where id = $1 and work is null and file_name is not null for update)
     update videos v set result_name = null, result_bytes = null, result_width = null, result_height = null, result_s = null, made_at = null,
                         edit = null, hook = null, hook_ask = null, error = null
       from old where v.id = old.id returning old.result_name`,
    [id],
  );
  if (!rows[0]) {
    const row = await rowOf(id);
    return !row ? 'Видео уже убрано.' : row.work ? 'Сейчас над видео идёт работа: дождитесь её или отмените, потом сбросьте.' : 'Исходника ещё нет: сбрасывать нечего.';
  }
  await drop(rows[0].result_name);
  return null;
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

/* ---------- BIO-SCAN HUD ---------- */

interface ScanTask { from: number; which: 'source' | 'result'; ranges: { startS: number; endS: number }[]; sfx: boolean; zoom: boolean; people?: BioPerson[] }

/** A new video: the chosen one with the BIO-SCAN HUD over the chosen seconds. Its id, or why not. */
export async function askBioScan(id: number, want: { which: 'source' | 'result'; stretches: { startS: number; endS: number | null }[]; sfx: boolean; zoom: boolean; people: BioPerson[] }): Promise<number | string> {
  if (!canBioScan()) return 'BIO-SCAN не установлен на сервере.';
  const { rows } = await pool.query<Row>('select * from videos where id = $1', [id]);
  const row = rows[0];
  if (!row) return 'Ролик уже убран.';
  const file = want.which === 'result' ? row.result_name : row.file_name;
  const durationS = want.which === 'result' ? row.result_s : row.duration_s;
  if (!file || !durationS) return want.which === 'result' ? 'Готового ролика ещё нет.' : 'Ролик ещё не загрузился.';
  const ranges = bioRanges(want.stretches, durationS);
  if (typeof ranges === 'string') return ranges;
  const people: BioPerson[] = [];
  for (const p of want.people) {
    const ok = bioPerson(p);
    if (typeof ok === 'string') return ok;
    people.push(ok);
  }
  const task: ScanTask = { from: id, which: want.which, ranges, sfx: want.sfx, zoom: want.zoom, people };
  const { rows: made } = await pool.query<{ id: string }>(
    `insert into videos (niche_id, name, task, work, asked_at) values ($1, $2, $3::jsonb, 'scan', now()) returning id`,
    [row.niche_id, `${people.length ? 'GAME-SCAN' : 'BIO-SCAN'} ${bioRangesText(ranges)} · ${row.name.slice(0, 80)}`, JSON.stringify(task)],
  );
  return Number(made[0]!.id);
}

/** The HUD drawn over its seconds; the rest of the picture and the sound are copied from the file as they are. */
async function bioScanVideo(row: Row, now: Going): Promise<void> {
  const task = row.task as ScanTask | null;
  if (!task || !Number.isInteger(task.from) || !Array.isArray(task.ranges) || task.ranges.length === 0) throw new Error('Не знаю, где рисовать BIO-SCAN.');
  const { rows } = await pool.query<Row>('select * from videos where id = $1', [task.from]);
  const from = rows[0];
  const name = task.which === 'result' ? from?.result_name : from?.file_name;
  if (!from || !name || !existsSync(pathOf(name))) throw new Error('Исходный ролик уже убран.');
  const input = pathOf(name);
  const json: unknown = JSON.parse((await run(config.ffprobeCommand, probeArgs(input, true), 60_000, 'FFPROBE_COMMAND')).stdout || 'null');
  const plan = bioPlan(json);
  const probe = parseProbe(json);
  if (!plan || !probe) throw new Error('Файл ролика не читается.');
  const durationS = probe.durationS;
  const ranges = task.ranges.filter((r) => r.startS < durationS).map((r) => ({ startS: r.startS, endS: Math.min(r.endS, durationS) }));
  const work = await mkdtemp(join(tmpdir(), 'xdao-bio-'));
  await mkdir(dir(), { recursive: true });
  const file = newName();
  const stop = now.stop.signal;
  try {
    const attempt = async (copy: boolean): Promise<boolean> => {
      const keys = copy ? readKeyframes((await run(config.ffprobeCommand, keyframeArgs(input), 10 * 60_000, 'FFPROBE_COMMAND')).stdout) : [];
      const pieces = copy ? bioPieces(ranges, keys, durationS) : [{ fromS: 0, toS: durationS, cutS: 0, ranges }];
      const total = pieces.reduce((s, p) => s + p.toS - p.fromS, 0) || 1;
      const sfx: { path: string; atS: number }[] = [];
      let before = 0;
      for (const [i, p] of pieces.entries()) {
        const out = join(work, `piece${i}.mp4`);
        const sound = join(work, `sfx${i}.wav`);
        const got = await runHud(
          { input, fromS: p.fromS, toS: p.toS, ranges: p.ranges, fps: plan.fps, width: plan.width, height: plan.height, matrix: plan.matrix, range: plan.range, tags: plan.tags, timescale: copy ? plan.timescale : '', zoom: task.zoom, people: task.people ?? [], out, sfx: sound },
          stop,
          (stage, share) => {
            now.step = stage;
            now.percent = Math.min(99, Math.floor(((before + share * (p.toS - p.fromS)) / total) * 100));
          },
        );
        if (got.sfx && task.sfx) sfx.push({ path: sound, atS: p.fromS });
        before += p.toS - p.fromS;
      }
      now.step = 2;
      now.percent = 0;
      let video = join(work, 'piece0.mp4');
      if (copy) {
        const kept = join(work, 'copy.mp4');
        await tool(bioCopyArgs(input, kept), stop);
        video = join(work, 'list.txt');
        await writeFile(video, bioConcat(pieces, durationS, kept, (i) => join(work, `piece${i}.mp4`)), 'utf8');
      }
      await tool(bioMuxArgs({ video, list: copy, source: input, hasAudio: plan.hasAudio, audioKbps: plan.audioKbps, durationS, sfx }, pathOf(file)), stop, (o) => {
        const at = progressSeconds(o);
        if (at !== null) now.percent = Math.min(99, Math.floor((at / durationS) * 100));
      });
      // Every frame must decode, and the length must stay; a copy that did not join cleanly is made the long way.
      const check = await run(config.ffmpegCommand, ['-hide_banner', '-nostdin', '-v', 'error', '-i', pathOf(file), '-map', '0:v:0', '-f', 'null', '-'], 30 * 60_000, 'FFMPEG_COMMAND');
      const is = await lookInto(pathOf(file));
      const clean = check.code === 0 && check.stderr.trim() === '' && Math.abs(is.durationS - durationS) <= 0.5 + pieces.length * 0.1;
      if (!clean) log(`${row.id}: BIO-SCAN ${copy ? 'склеился неровно, делаю целиком' : 'вышел неровным'}: ${lastLine(check.stderr) || `${is.durationS} из ${durationS} с`}`);
      return clean;
    };
    if (!plan.copy) log(`${row.id}: BIO-SCAN целиком, без копирования хвоста: ${plan.why}`);
    if (!(plan.copy && (await attempt(true))) && !(await attempt(false))) throw new Error('BIO-SCAN собрался с ошибками. Попробуйте ещё раз.');
    const is = await lookInto(pathOf(file));
    const { rowCount } = await pool.query(
      `update videos set file_name = $2, width = $3, height = $4, duration_s = $5, has_audio = $6, work = null, running = false, error = null, task = null where id = $1 and running and work = 'scan'`,
      [row.id, file, is.width, is.height, is.durationS, is.hasAudio],
    );
    if (!rowCount) throw new Cancelled();
  } catch (err) {
    await drop(file);
    throw err instanceof HudStopped ? new Cancelled() : err;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ---------- the queue ---------- */

async function runOne(row: Row, now: Going): Promise<void> {
  const id = Number(row.id);
  const started = Date.now();
  try {
    await { away: fetchAway, link: fetchLink, fetch: fetchPost, hook: thinkHook, make, split: splitVideo, join: joinVideos, scan: bioScanVideo }[now.kind](row, now);
    log(`${id}: ${{ away: 'скачано с YouTube', link: 'скачано по ссылке', fetch: 'загружено', hook: 'хук придуман', make: 'готово', split: 'порезано на части', join: 'склеено', scan: 'BIO-SCAN готов' }[now.kind]} за ${Math.round((Date.now() - started) / 1000)} с`);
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

/** One of each kind of work at a time: the processor also serves the panel and cuts clips. */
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
      for (const kind of [...(serverFetchesYoutube() ? (['away'] as const) : []), 'link', 'fetch', 'hook', 'make', 'split', 'join', 'scan'] as const) {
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
