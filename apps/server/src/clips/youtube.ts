/**
 * Talking to YouTube: does the video exist, and what do its subtitles say.
 * Subtitles and files go through the yt-dlp program (set YTDLP_COMMAND in .env if it is not on PATH). Searches go
 * through the YouTube Data API when YOUTUBE_API_KEY is set, and through yt-dlp otherwise or when the key's day is spent.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiRefusal, parseApiSearchIds, parseApiVideos, parseJson3, parseVtt, parseYtSearch, watchUrl, type FoundVideo, type Segment } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config } from '../config';
import { killTree } from '../killtree';
import { DiskCache } from '../web/cache';
import { withCookies } from './cookies';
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
  return youtube.through(() => withCookies((cookies) => new Promise((resolve, reject) => {
    // Only the arguments given here count: yt-dlp would also read a settings file from the folder it is started in.
    const child = spawn(command, ['--ignore-config', ...cookies, ...(deno ? ['--js-runtimes', `deno:${deno}`] : []), ...args], {
      windowsHide: true,
      // Titles come in every alphabet; without this Windows prints them in the console's code page.
      env: { ...toolEnv(), PYTHONIOENCODING: 'utf-8' },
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
  })), isSearch);
}


/** Searches go one after another, whoever asks: several at once from one address look like an attack to YouTube. */
let lastSearch: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = lastSearch.then(work, work);
  lastSearch = mine;
  return mine;
}

/** The day's quota of the key is spent: searches go through yt-dlp until it is renewed (midnight in California, 08:00 UTC in winter). */
let keyRestsUntil = 0;
const nextQuotaDay = (now = new Date()) => {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 5));
  return at.getTime() > now.getTime() ? at.getTime() : at.getTime() + 86_400_000;
};
class KeyRefused extends Error {}

/** One call of the YouTube Data API. The key is sent only to Google and never written to a log or an error. */
async function dataApi(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('key', config.youtubeApiKey);
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const answer: unknown = await res.json().catch(() => null);
  if (res.ok) return answer;
  if (apiRefusal(answer) === 'quota') {
    keyRestsUntil = nextQuotaDay();
    throw new KeyRefused('на сегодня лимит ключа исчерпан');
  }
  // A wrong key or an API not switched on: an hour of the old way, then the key is tried again.
  if (res.status === 400 || res.status === 401 || res.status === 403) keyRestsUntil = Date.now() + 3_600_000;
  throw new KeyRefused(`ответ ${res.status}`);
}

/** The search through the key: 100 units of the day's 10 000 for the search, 1 for the lengths and views of its videos. */
async function searchByKey(query: string, count: number): Promise<FoundVideo[]> {
  const ids = parseApiSearchIds(await dataApi('search', { part: 'id', type: 'video', maxResults: String(Math.min(50, Math.max(1, count))), q: query }));
  if (ids.length === 0) return [];
  return parseApiVideos(await dataApi('videos', { part: 'snippet,contentDetails,statistics', id: ids.join(',') }), ids);
}

/** YouTube's own search, the first `count` results. Spends no model quota. An empty list is an ordinary answer. */
export async function searchYouTube(query: string, count: number): Promise<FoundVideo[]> {
  if (config.youtubeApiKey && Date.now() >= keyRestsUntil) {
    try {
      return await searchByKey(query, count);
    } catch (err) {
      // Whatever the key could not do, the search is still made the old way.
      console.error(`[youtube] поиск по ключу не удался (${err instanceof Error ? err.message : String(err)}), ищу через yt-dlp`);
    }
  }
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

/**
 * The height of the best picture a video has, from what YouTube said about it. Null when it does not say.
 * Entries without a picture (sound only, the strips of small frames for the progress bar) do not count.
 */
export function bestHeight(page: unknown): number | null {
  const formats = (page as { formats?: unknown } | null)?.formats;
  if (!Array.isArray(formats)) return null;
  const heights = formats
    .filter((f): f is { vcodec?: unknown; height?: unknown } => typeof f === 'object' && f !== null)
    .filter((f) => typeof f.vcodec === 'string' && f.vcodec !== 'none')
    .map((f) => Number(f.height))
    .filter((h) => Number.isFinite(h) && h > 0);
  return heights.length > 0 ? Math.max(...heights) : null;
}

/**
 * The height of the best picture of a video whose page is already here; null when it is not, or does not say.
 * YouTube is not asked: this only spares the work on a video that would be thrown away after the cut.
 */
export async function knownHeight(youtubeId: string): Promise<number | null> {
  try {
    const path = join(PAGES_DIR, `${youtubeId}.json`);
    if (Date.now() - (await stat(path)).mtimeMs >= PAGE_LIVES_MS) return null;
    return bestHeight(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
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
