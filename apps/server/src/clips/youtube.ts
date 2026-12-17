/**
 * Talking to YouTube without an API key: does the video exist, and what do its subtitles say.
 * Searching and subtitles go through the yt-dlp program (set YTDLP_COMMAND in .env if it is not on PATH).
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJson3, parseVtt, parseYtSearch, watchUrl, type FoundVideo, type Segment } from '@xdao/shared';
import { killTree } from '../killtree';
import { DiskCache } from '../web/cache';
import { youtube } from './gate';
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
async function ytdlp(args: string[], isSearch = false): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const command = process.env.YTDLP_COMMAND?.trim() || 'yt-dlp';
  const deno = process.env.YTDLP_DENO_PATH?.trim();
  return youtube.through(() => new Promise((resolve, reject) => {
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
  }), isSearch);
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
  const { code, stdout, stderr } = await inTurn(() => ytdlp(['--flat-playlist', '--dump-json', '--no-warnings', `ytsearch${count}:${query}`], true));
  const videos = parseYtSearch(stdout);
  if (videos.length === 0 && code !== 0) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
  return videos;
}

/** What YouTube said about a video. The addresses of its files in there live about six hours. */
const PAGES_DIR = join(tmpdir(), 'xdao-pages');
const PAGE_LIVES_MS = 3 * 3_600_000;
const asked = new Map<string, Promise<string>>();

/**
 * The video's page, asked for once and kept in a file: the subtitles, the copy to look at and the cut are
 * then taken from it without asking YouTube about the same video again. Returns the path of the file.
 */
export function videoPage(youtubeId: string): Promise<string> {
  const going = asked.get(youtubeId);
  if (going) return going;
  const work = askPage(youtubeId).finally(() => asked.delete(youtubeId));
  asked.set(youtubeId, work);
  return work;
}

async function askPage(youtubeId: string): Promise<string> {
  const path = join(PAGES_DIR, `${youtubeId}.json`);
  const age = (at: number) => Date.now() - at;
  if (age(await stat(path).then((s) => s.mtimeMs, () => 0)) < PAGE_LIVES_MS) return path;
  // The id was validated as 11 safe characters.
  const { code, stdout, stderr } = await ytdlp(['--skip-download', '--dump-single-json', '--no-playlist', '--no-warnings', watchUrl(youtubeId)]);
  if (code !== 0 || !stdout.trim().startsWith('{')) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
  await mkdir(PAGES_DIR, { recursive: true });
  for (const name of await readdir(PAGES_DIR)) {
    const old = join(PAGES_DIR, name);
    if (age(await stat(old).then((s) => s.mtimeMs, () => Date.now())) > PAGE_LIVES_MS) await rm(old, { force: true }).catch(() => undefined);
  }
  await writeFile(path, stdout);
  return path;
}

/** The same request with the video taken from its saved page; the address is the last argument. */
export async function fromPage(youtubeId: string, args: string[]): Promise<string[]> {
  return [...args.slice(0, -1), '--load-info-json', await videoPage(youtubeId)];
}

/**
 * Which English subtitles a video has. "en-orig" is what was recognised in the video itself; then the
 * subtitles somebody uploaded. Automatic "en" without "en-orig" is a machine translation of a video in
 * another language: nobody says those words in it, and YouTube refuses to give it.
 */
export function englishTrack(page: unknown): { lang: string; from: '--write-auto-subs' | '--write-subs' } | null {
  const { automatic_captions: auto, subtitles: uploaded } = (page ?? {}) as { automatic_captions?: Record<string, unknown> | null; subtitles?: Record<string, unknown> | null };
  if (auto?.['en-orig']) return { lang: 'en-orig', from: '--write-auto-subs' };
  const langs = Object.keys(uploaded ?? {});
  const lang = langs.find((l) => l === 'en') ?? langs.find((l) => /^en(-|$)/.test(l));
  return lang ? { lang, from: '--write-subs' } : null;
}

/** Subtitles already read, for a while: the search, the frame view and the writer ask for the same video. */
const known = new DiskCache(join(tmpdir(), 'xdao-subtitles'), 30 * 24 * 3_600_000, 1000);

/** English subtitles of a video (uploaded or automatic). An empty list means the video has none. */
export async function subtitles(youtubeId: string): Promise<Segment[]> {
  const before = await known.get<Segment[]>(youtubeId);
  if (before) return before;
  const page = await videoPage(youtubeId);
  const track = englishTrack(JSON.parse(await readFile(page, 'utf8')));
  if (!track) return [];
  const dir = await mkdtemp(join(tmpdir(), 'xdao-subs-'));
  try {
    const { code, stderr } = await ytdlp(['--ignore-errors', '--skip-download', track.from, '--sub-langs', track.lang, '--sub-format', 'json3/vtt', '-o', join(dir, 'v'), '--load-info-json', page]);
    for (const file of (await readdir(dir)).sort()) {
      const text = await readFile(join(dir, file), 'utf8');
      const segments = file.endsWith('.json3') ? parseJson3(JSON.parse(text)) : file.endsWith('.vtt') ? parseVtt(text) : [];
      if (segments.length === 0) continue;
      await known.put(youtubeId, segments);
      return segments;
    }
    if (code !== 0 || /HTTP Error (429|403)/.test(stderr)) throw new Error(`yt-dlp: ${lastLine(stderr) || `код ${code}`}`);
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
