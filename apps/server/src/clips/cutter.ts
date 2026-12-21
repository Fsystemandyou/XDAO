/**
 * Makes the file of a clip: downloads only the needed stretch with yt-dlp,
 * encodes it for X with ffmpeg, then checks the result: is there a moving
 * picture, is there sound, is the quality acceptable.
 *
 * The file is an ordinary re-encode. Nothing here tries to make the video look
 * like a different one to X.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { analyzeArgs, clipFileVerdict, downloadArgs, encodeArgs, isOwnFile, lastFrameArgs, parseAnalysis, parseProbe, probeArgs, watchUrl, type Probe } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config } from '../config';
import { pool } from '../db';
import { killTree } from '../killtree';
import { withCookies } from './cookies';
import { refusedHere, videosOff, youtube, YouTubeRests } from './gate';
import { ownPath } from './own';
import { fromPage } from './youtube';
import { lastLine } from './lastline';

/** A stretch of two minutes takes well under a minute; longer means YouTube has stalled. The file is retried later. */
const DOWNLOAD_TIMEOUT_MS = 3 * 60_000;
const ENCODE_TIMEOUT_MS = 10 * 60_000;
const KEEP_OUTPUT = 400_000;

export const clipsDir = () => join(config.mediaDir, 'clips');

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a program without a shell. Arguments are passed as a list, so nothing in them is ever interpreted. */
export function run(command: string, args: string[], timeoutMs: number, envName: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, env: toolEnv() });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => killTree(child), timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout = (stdout + c).slice(-KEEP_OUTPUT)));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr = (stderr + c).slice(-KEEP_OUTPUT)));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Не удалось запустить ${command}: ${e.message}. Установите программу или укажите ${envName} в .env.`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}


/** Length of the operator's own file in seconds; null when it is not a video. */
export const ownLength = (id: string): Promise<number | null> => fileLength(ownPath(id));

/** The same for any file that came from outside. */
export async function fileLength(path: string): Promise<number | null> {
  const probed = await run(config.ffprobeCommand, probeArgs(path, true), 60_000, 'FFPROBE_COMMAND');
  try {
    const json = JSON.parse(probed.stdout) as { streams?: { codec_type?: string }[] };
    const probe = parseProbe(json);
    if (probe) return probe.hasVideo && probe.durationS > 0 ? probe.durationS : null;
    if (!json.streams?.some((s) => s.codec_type === 'video')) return null;
  } catch {
    return null;
  }
  // A video written by a browser as it was recorded has no length in its head: the time of its last frame is the length.
  const times = await run(config.ffprobeCommand, lastFrameArgs(path), 60_000, 'FFPROBE_COMMAND');
  const last = Math.max(0, ...times.stdout.split(/\s+/).map(Number).filter(Number.isFinite));
  return last > 0 ? last : null;
}

export type FileOutcome = { state: 'ready' } | { state: 'rejected'; reason: string } | { state: 'error'; note: string };

type Cut = { state: 'cut'; out: string; bytes: number; note: string | null; probe: Probe } | { state: 'rejected'; reason: string };

/** Downloads, encodes and checks one stretch inside `dir`. Throws when a tool fails. Records nothing. */
async function cut(clip: { youtubeId: string; startS: number; endS: number }, dir: string): Promise<Cut> {
  if (isOwnFile(clip.youtubeId)) return finish(ownPath(clip.youtubeId), dir, clip);
  // A full path in FFMPEG_COMMAND is handed to yt-dlp as well: it needs ffmpeg to cut.
  const ffmpegLocation = /[\\/]/.test(config.ffmpegCommand) ? config.ffmpegCommand : undefined;
  const args = await fromPage(clip.youtubeId, downloadArgs({ url: watchUrl(clip.youtubeId), startS: clip.startS, endS: clip.endS, outTemplate: join(dir, 'raw.%(ext)s'), ffmpegLocation }));
  const download = await youtube.through(() => withCookies((cookies) => run(
    config.ytdlpCommand,
    // Only the arguments given here count: yt-dlp would also read a settings file from the folder it is started in.
    ['--ignore-config', ...cookies, ...(config.ytdlpJsRuntime ? ['--js-runtimes', `deno:${config.ytdlpJsRuntime}`] : []), ...args],
    DOWNLOAD_TIMEOUT_MS,
    'YTDLP_COMMAND',
  )));
  const raw = (await readdir(dir)).find((f) => f.startsWith('raw.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (!raw) throw new Error(`yt-dlp не скачал отрезок: ${lastLine(download.stderr) || `код ${download.code}`}`);
  return finish(join(dir, raw), dir);
}

/** Encodes and checks. With `stretch` the input is a whole video and only that part is taken. */
async function finish(input: string, dir: string, stretch?: { startS: number; endS: number }): Promise<Cut> {
  const out = join(dir, 'out.mp4');
  const encode = await run(config.ffmpegCommand, encodeArgs(input, out, stretch), ENCODE_TIMEOUT_MS, 'FFMPEG_COMMAND');
  if (encode.code !== 0) throw new Error(`ffmpeg не перекодировал отрезок: ${lastLine(encode.stderr) || `код ${encode.code}`}`);

  const probed = await run(config.ffprobeCommand, probeArgs(out), 60_000, 'FFPROBE_COMMAND');
  let probe: Probe | null = null;
  try {
    probe = parseProbe(JSON.parse(probed.stdout));
  } catch {
    // An unreadable answer is treated as "no video" below.
  }
  const analyzed = await run(config.ffmpegCommand, analyzeArgs(out), ENCODE_TIMEOUT_MS, 'FFMPEG_COMMAND');
  const analysis = parseAnalysis(analyzed.stderr, probe?.durationS ?? 0);
  const bytes = (await stat(out)).size;

  const verdict = clipFileVerdict(probe, analysis, bytes);
  if (!verdict.ok || !probe) return { state: 'rejected', reason: verdict.reason ?? 'Файл не прошёл проверку.' };
  return { state: 'cut', out, bytes, note: verdict.note, probe };
}

/** Puts the file in its place and records it, with its edges. */
async function keep(clipId: number, stretch: { startS: number; endS: number }, made: Extract<Cut, { state: 'cut' }>): Promise<void> {
  await mkdir(clipsDir(), { recursive: true });
  // Every cut gets a name of its own: the old file stays whole until the new one is recorded, and
  // Windows does not let a file be replaced while somebody is watching it.
  const name = `${clipId}-${Date.now()}.mp4`;
  await copyFile(made.out, join(clipsDir(), name));
  const old = (await pool.query<{ file_name: string | null; clean_name: string | null }>('select file_name, clean_name from clips where id = $1', [clipId])).rows[0];
  await pool.query(
    `update clips
        set file_state = 'ready', file_name = $2, file_bytes = $3, file_note = $4,
            width = $5, height = $6, duration_s = $7, start_s = $8, end_s = $9,
            style = null, clean_name = null, clean_width = null, clean_height = null
      where id = $1`,
    [clipId, name, made.bytes, made.note, made.probe.width, made.probe.height, made.probe.durationS.toFixed(2), stretch.startS, stretch.endS],
  );
  for (const file of [old?.file_name, old?.clean_name]) {
    if (file && file !== name) await rm(join(clipsDir(), basename(file)), { force: true }).catch(() => undefined);
  }
}

/** What the work on a file answers when the operator took the request back while the file was being made. */
export const TAKEN_BACK = 'Работа отменена.';

/**
 * Cuts a clip anew by the operator's edges. Null on success; otherwise the reason, and the old clip stays as it was.
 * `dropped` says whether the request was taken back meanwhile: the cut takes minutes, and a file that nobody waits
 * for any more must not replace the clip, least of all the one a later request has just made.
 */
export async function recutClip(clipId: number, startS: number, endS: number, dropped?: () => Promise<boolean>): Promise<string | null> {
  const { rows } = await pool.query<{ youtube_id: string }>('select youtube_id from clips where id = $1', [clipId]);
  if (!rows[0]) return 'Клип не найден.';
  if (isOwnFile(rows[0].youtube_id) && !existsSync(ownPath(rows[0].youtube_id))) return 'Ваш исходный файл уже удалён: он хранится 30 дней. Дайте его ещё раз кнопкой «Свой ролик».';
  const dir = await mkdtemp(join(tmpdir(), 'xdao-cut-'));
  try {
    const made = await cut({ youtubeId: rows[0].youtube_id, startS, endS }, dir);
    if (made.state === 'rejected') return made.reason;
    if (await dropped?.()) return TAKEN_BACK;
    await keep(clipId, { startS, endS }, made);
    return null;
  } catch (err) {
    const note = err instanceof Error ? err.message.slice(0, 300) : 'Неизвестная ошибка.';
    console.error(`[клипы] обрезка клипа ${clipId}: ${note}`);
    return note.startsWith('yt-dlp не скачал') ? 'Этот отрезок не скачался. Проверьте, что он не выходит за конец ролика, и попробуйте ещё раз.' : note;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * ready    - the file is saved and can be downloaded
 * rejected - the stretch is not fit for a post (a photo with sound, no sound, poor picture); the clip is marked as refused
 * error    - a tool failed (no yt-dlp, YouTube refused, disk); the moment stays, the file can be retried
 */
export async function prepareClipFile(clip: { id: number; youtubeId: string; startS: number; endS: number }): Promise<FileOutcome> {
  await pool.query('update clips set file_attempts = file_attempts + 1 where id = $1', [clip.id]);
  const dir = await mkdtemp(join(tmpdir(), 'xdao-cut-'));
  try {
    const made = await cut(clip, dir);
    if (made.state === 'rejected') {
      await pool.query(`update clips set verdict = 'rejected', reason = $2, file_state = 'none', file_note = $2 where id = $1`, [clip.id, made.reason]);
      return made;
    }
    await keep(clip.id, clip, made);
    return { state: 'ready' };
  } catch (err) {
    let note = err instanceof Error ? err.message.slice(0, 400) : 'Неизвестная ошибка.';
    // A refusal says nothing about this clip: it is tried again later and does not count.
    const refused = err instanceof YouTubeRests || refusedHere(note);
    if (refused) note = videosOff() ? new YouTubeRests().message : 'YouTube временно не отдаёт ролики этому серверу. Панель скачает файл сама, когда он снова ответит.';
    await pool.query(`update clips set file_state = 'error', file_note = $2, file_attempts = greatest(file_attempts - $3, 0) where id = $1`, [clip.id, note, refused ? 1 : 0]);
    return { state: 'error', note };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const MAX_FILE_ATTEMPTS = 3;
/** The same file is not asked for again sooner: YouTube seldom changes its mind within a minute. */
const FILE_PAUSE_MS = 20 * 60_000;
const lastTry = new Map<number, number>();

/**
 * Clips the database calls ready whose file is not on the disk: after the database was brought back from a
 * copy (the files are not in it), or after somebody cleaned the folder. They are marked as not made, so that
 * the card says so and the fresh ones are made again, instead of a player that plays nothing.
 * Without the folder itself nothing is touched: a disk that is not there yet is no reason to make everything anew.
 */
export async function markLostFiles(): Promise<number> {
  if (!existsSync(clipsDir())) return 0;
  const { rows } = await pool.query<{ id: number; file_name: string }>(`select id, file_name from clips where verdict = 'ok' and file_state = 'ready' and file_name is not null`);
  const lost = rows.filter((r) => !existsSync(join(clipsDir(), basename(r.file_name)))).map((r) => r.id);
  if (lost.length === 0) return 0;
  await pool.query(
    `update clips set file_state = 'error', file_attempts = 0, file_note = 'Файла клипа нет на диске. Свежий клип будет сделан заново (оформление нужно наложить ещё раз); для старого нажмите «Найти другой клип» или обрежьте его ещё раз.' where id = any($1::int[]) and file_state = 'ready'`,
    [lost],
  );
  return lost.length;
}

/**
 * Tries again for clips whose file could not be made (YouTube refused, a tool
 * was missing). One per call: encoding is heavy.
 */
export async function retryClipFiles(): Promise<{ ready: number; failed: number }> {
  const result = { ready: 0, failed: 0 };
  if (youtube.resting()) return result;
  const { rows } = await pool.query<{ id: number; candidate_id: number; youtube_id: string; start_s: number; end_s: number }>(
    `select k.id, k.candidate_id, k.youtube_id, k.start_s, k.end_s
       from clips k
      where k.verdict = 'ok' and k.file_state = 'error' and k.file_attempts < $1
        and k.start_s is not null and k.end_s is not null and k.created_at > now() - interval '2 days' and not (k.id = any($2::int[]))
      order by k.file_attempts, random()
      limit 1`,
    [MAX_FILE_ATTEMPTS, [...lastTry].filter(([, at]) => Date.now() - at < FILE_PAUSE_MS).map(([id]) => id)],
  );
  for (const row of rows) {
    lastTry.set(row.id, Date.now());
    const outcome = await prepareClipFile({ id: row.id, youtubeId: row.youtube_id, startS: row.start_s, endS: row.end_s });
    if (outcome.state === 'ready') result.ready++;
    else result.failed++;
    if (outcome.state === 'rejected') {
      // The only clip of the hero turned out unfit: the card must say so.
      await pool.query(
        `update candidates c
            set clip_state = 'none', clip_note = $2
          where c.id = $1
            and not exists (select 1 from clips k where k.candidate_id = c.id and k.verdict = 'ok')`,
        [row.candidate_id, outcome.reason],
      );
    }
  }
  return result;
}
