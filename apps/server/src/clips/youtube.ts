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
import { lastLine } from './lastline';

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


/** Searches go one after another, whoever asks: several at once from one address look like an attack to YouTube. */
let lastSearch: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = lastSearch.then(work, work);
  lastSearch = mine;
  return mine;
}

/** YouTube's own search, the first `count` results. Spends no model quota. An empty list is an ordinary answer. */
export async function searchYouTube(query: string, count: number): Promise<FoundVideo[]> {
  const { code, stdout, stderr } = await inTurn(() => ytdlp(['--flat-playlist', '--dump-json', '--no-warnings', `ytsearch${count}:${query}`]));
  const videos = parseYtSearch(stdout);
  if (videos.length === 0 && code !== 0) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
  return videos;
}

/**
 * What to ask for, one request after another until something comes.
 * "en-orig" is what was recognised in the video itself; then the subtitles somebody uploaded.
 * Automatic "en" without "en-orig" is a machine translation of a video in another language: nobody
 * says those words in it, and YouTube refuses to give it with "too many requests".
 * --ignore-errors lets the other tracks through.
 */
const SUBTITLE_TRACKS = [
  { langs: 'en-orig', from: ['--write-subs', '--write-auto-subs'] },
  { langs: 'en.*', from: ['--write-subs'] },
];

/** Subtitles already read, for a while: the search, the frame view and the writer ask for the same video. */
const KEEP_SUBTITLES = 60;
const known = new Map<string, Segment[]>();

/** English subtitles of a video (uploaded or automatic). An empty list means the video has none. */
export async function subtitles(youtubeId: string): Promise<Segment[]> {
  const before = known.get(youtubeId);
  if (before) return before;
  let trouble: string | null = null;
  for (const tracks of SUBTITLE_TRACKS) {
    const read = await readTracks(youtubeId, tracks);
    if (read.segments.length > 0) {
      known.set(youtubeId, read.segments);
      const oldest = known.keys().next().value;
      if (known.size > KEEP_SUBTITLES && oldest !== undefined) known.delete(oldest);
      return read.segments;
    }
    trouble ??= read.trouble;
  }
  if (trouble) throw new Error(trouble);
  return [];
}

async function readTracks(youtubeId: string, tracks: (typeof SUBTITLE_TRACKS)[number]): Promise<{ segments: Segment[]; trouble: string | null }> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-subs-'));
  try {
    // The id was validated as 11 safe characters.
    const { code, stderr } = await ytdlp(['--ignore-errors', '--skip-download', ...tracks.from, '--sub-langs', tracks.langs, '--sub-format', 'json3/vtt', '--no-playlist', '-o', join(dir, 'v'), watchUrl(youtubeId)]);
    const files = (await readdir(dir)).sort();
    for (const file of files) {
      const text = await readFile(join(dir, file), 'utf8');
      const segments = file.endsWith('.json3') ? parseJson3(JSON.parse(text)) : file.endsWith('.vtt') ? parseVtt(text) : [];
      if (segments.length > 0) return { segments, trouble: null };
    }
    const refused = code !== 0 || /HTTP Error (429|403)/.test(stderr);
    return { segments: [], trouble: refused ? `yt-dlp: ${lastLine(stderr) || `код ${code}`}` : null };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
