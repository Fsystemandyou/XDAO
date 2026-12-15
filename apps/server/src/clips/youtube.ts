/**
 * Talking to YouTube without an API key: does the video exist, and what do its subtitles say.
 * Searching and subtitles go through the yt-dlp program (set YTDLP_COMMAND in .env if it is not on PATH).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJson3, parseVtt, parseYtSearch, watchUrl, type FoundVideo, type Segment } from '@xdao/shared';
import { killTree } from '../killtree';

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

/** Runs yt-dlp without a shell: arguments are passed as a list and never interpreted. */
async function ytdlp(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const command = process.env.YTDLP_COMMAND?.trim() || 'yt-dlp';
  const deno = process.env.YTDLP_DENO_PATH?.trim();
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...(deno ? ['--js-runtimes', `deno:${deno}`] : []), ...args], {
      windowsHide: true,
      // Titles come in every alphabet; without this Windows prints them in the console's code page.
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => killTree(child), TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Не удалось запустить ${command}: ${e.message}. Установите yt-dlp или укажите YTDLP_COMMAND в .env.`));
    });
    child.on('close', (exit) => {
      clearTimeout(timer);
      resolve({ code: exit, stdout: out, stderr: err });
    });
  });
}

const lastLine = (text: string) => text.trim().split('\n').pop()?.slice(0, 300) ?? '';

/** YouTube's own search, the first `count` results. Spends no model quota. An empty list is an ordinary answer. */
export async function searchYouTube(query: string, count: number): Promise<FoundVideo[]> {
  const { code, stdout, stderr } = await ytdlp(['--flat-playlist', '--dump-json', '--no-warnings', `ytsearch${count}:${query}`]);
  const videos = parseYtSearch(stdout);
  if (videos.length === 0 && code !== 0) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
  return videos;
}

/** English subtitles of a video (uploaded or automatic). An empty list means the video has none. */
export async function subtitles(youtubeId: string): Promise<Segment[]> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-subs-'));
  try {
    // The id was validated as 11 safe characters.
    const { code, stderr } = await ytdlp(['--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*', '--sub-format', 'json3/vtt', '--no-playlist', '-o', join(dir, 'v'), watchUrl(youtubeId)]);

    const files = (await readdir(dir)).sort();
    const json3 = files.find((f) => f.endsWith('.json3'));
    const vtt = files.find((f) => f.endsWith('.vtt'));
    if (json3) return parseJson3(JSON.parse(await readFile(join(dir, json3), 'utf8')));
    if (vtt) return parseVtt(await readFile(join(dir, vtt), 'utf8'));
    if (code !== 0) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
