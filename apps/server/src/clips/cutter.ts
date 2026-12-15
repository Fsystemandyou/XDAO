/**
 * Makes the file of a clip: downloads only the needed stretch with yt-dlp,
 * encodes it for X with ffmpeg, then checks the result: is there a moving
 * picture, is there sound, is the quality acceptable.
 *
 * The file is an ordinary re-encode. Nothing here tries to make the video look
 * like a different one to X.
 */
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeArgs, clipFileVerdict, downloadArgs, encodeArgs, parseAnalysis, parseProbe, probeArgs, watchUrl } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { killTree } from '../killtree';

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
function run(command: string, args: string[], timeoutMs: number, envName: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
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

const lastLine = (text: string) => text.trim().split('\n').pop()?.trim().slice(0, 300) ?? '';

export type FileOutcome = { state: 'ready' } | { state: 'rejected'; reason: string } | { state: 'error'; note: string };

/**
 * ready    - the file is saved and can be downloaded
 * rejected - the stretch is not fit for a post (a photo with sound, no sound, poor picture); the clip is marked as refused
 * error    - a tool failed (no yt-dlp, YouTube refused, disk); the moment stays, the file can be retried
 */
export async function prepareClipFile(clip: { id: number; youtubeId: string; startS: number; endS: number }): Promise<FileOutcome> {
  await pool.query('update clips set file_attempts = file_attempts + 1 where id = $1', [clip.id]);
  const dir = await mkdtemp(join(tmpdir(), 'xdao-cut-'));
  try {
    // A full path in FFMPEG_COMMAND is handed to yt-dlp as well: it needs ffmpeg to cut.
    const ffmpegLocation = /[\\/]/.test(config.ffmpegCommand) ? config.ffmpegCommand : undefined;
    const download = await run(
      config.ytdlpCommand,
      [...(config.ytdlpJsRuntime ? ['--js-runtimes', `deno:${config.ytdlpJsRuntime}`] : []), ...downloadArgs({ url: watchUrl(clip.youtubeId), startS: clip.startS, endS: clip.endS, outTemplate: join(dir, 'raw.%(ext)s'), ffmpegLocation })],
      DOWNLOAD_TIMEOUT_MS,
      'YTDLP_COMMAND',
    );
    const raw = (await readdir(dir)).find((f) => f.startsWith('raw.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
    if (!raw) throw new Error(`yt-dlp не скачал отрезок: ${lastLine(download.stderr) || `код ${download.code}`}`);

    const out = join(dir, 'out.mp4');
    const encode = await run(config.ffmpegCommand, encodeArgs(join(dir, raw), out), ENCODE_TIMEOUT_MS, 'FFMPEG_COMMAND');
    if (encode.code !== 0) throw new Error(`ffmpeg не перекодировал отрезок: ${lastLine(encode.stderr) || `код ${encode.code}`}`);

    const probed = await run(config.ffprobeCommand, probeArgs(out), 60_000, 'FFPROBE_COMMAND');
    let probe = null;
    try {
      probe = parseProbe(JSON.parse(probed.stdout));
    } catch {
      // An unreadable answer is treated as "no video" below.
    }
    const analyzed = await run(config.ffmpegCommand, analyzeArgs(out), ENCODE_TIMEOUT_MS, 'FFMPEG_COMMAND');
    const analysis = parseAnalysis(analyzed.stderr, probe?.durationS ?? 0);
    const bytes = (await stat(out)).size;

    const verdict = clipFileVerdict(probe, analysis, bytes);
    if (!verdict.ok || !probe) {
      const reason = verdict.reason ?? 'Файл не прошёл проверку.';
      await pool.query(`update clips set verdict = 'rejected', reason = $2, file_state = 'none', file_note = $2 where id = $1`, [clip.id, reason]);
      return { state: 'rejected', reason };
    }

    await mkdir(clipsDir(), { recursive: true });
    const name = `${clip.id}.mp4`;
    await copyFile(out, join(clipsDir(), name));
    await pool.query(
      `update clips
          set file_state = 'ready', file_name = $2, file_bytes = $3, file_note = $4,
              width = $5, height = $6, duration_s = $7
        where id = $1`,
      [clip.id, name, bytes, verdict.note, probe.width, probe.height, probe.durationS.toFixed(2)],
    );
    return { state: 'ready' };
  } catch (err) {
    const note = err instanceof Error ? err.message.slice(0, 400) : 'Неизвестная ошибка.';
    await pool.query(`update clips set file_state = 'error', file_note = $2 where id = $1`, [clip.id, note]);
    return { state: 'error', note };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const MAX_FILE_ATTEMPTS = 3;

/**
 * Tries again for clips whose file could not be made (YouTube refused, a tool
 * was missing). One per call: encoding is heavy.
 */
export async function retryClipFiles(): Promise<{ ready: number; failed: number }> {
  const result = { ready: 0, failed: 0 };
  const { rows } = await pool.query<{ id: number; candidate_id: number; youtube_id: string; start_s: number; end_s: number }>(
    `select k.id, k.candidate_id, k.youtube_id, k.start_s, k.end_s
       from clips k
      where k.verdict = 'ok' and k.file_state = 'error' and k.file_attempts < $1
        and k.start_s is not null and k.end_s is not null
      order by k.id
      limit 1`,
    [MAX_FILE_ATTEMPTS],
  );
  for (const row of rows) {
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
