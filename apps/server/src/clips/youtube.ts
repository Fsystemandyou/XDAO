/**
 * Talking to YouTube without an API key: does the video exist, and what do its subtitles say.
 * Subtitles are read with the yt-dlp program (set YTDLP_COMMAND in .env if it is not on PATH).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJson3, parseVtt, watchUrl, type Segment } from '@xdao/shared';

const TIMEOUT_MS = 90_000;

/** Title and channel of a public video, or null when the video is gone, private or not embeddable. */
export async function videoInfo(youtubeId: string): Promise<{ title: string | null; channel: string | null } | null> {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(youtubeId))}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status !== 200) return null;
  const json = (await res.json().catch(() => null)) as { title?: string; author_name?: string } | null;
  return { title: json?.title ?? null, channel: json?.author_name ?? null };
}

/** English subtitles of a video (uploaded or automatic). An empty list means the video has none. */
export async function subtitles(youtubeId: string): Promise<Segment[]> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-subs-'));
  try {
    const command = process.env.YTDLP_COMMAND?.trim() || 'yt-dlp';
    // The id was validated as 11 safe characters, and no shell is involved.
    const deno = process.env.YTDLP_DENO_PATH?.trim();
    const args = [...(deno ? ['--js-runtimes', `deno:${deno}`] : []), '--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*', '--sub-format', 'json3/vtt', '--no-playlist', '-o', join(dir, 'v'), watchUrl(youtubeId)];
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(command, args, { windowsHide: true });
      let err = '';
      const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
      child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`Не удалось запустить ${command}: ${e.message}. Установите yt-dlp или укажите YTDLP_COMMAND в .env.`));
      });
      child.on('close', (exit) => {
        clearTimeout(timer);
        resolve({ code: exit, stderr: err });
      });
    });

    const files = (await readdir(dir)).sort();
    const json3 = files.find((f) => f.endsWith('.json3'));
    const vtt = files.find((f) => f.endsWith('.vtt'));
    if (json3) return parseJson3(JSON.parse(await readFile(join(dir, json3), 'utf8')));
    if (vtt) return parseVtt(await readFile(join(dir, vtt), 'utf8'));
    if (code !== 0) throw new Error(`yt-dlp: ${stderr.trim().split('\n').pop()?.slice(0, 300) ?? `код ${code}`}`);
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
