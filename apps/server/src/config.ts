import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Repository root: apps/server/src -> three levels up. */
export const repoRoot = resolve(here, '../../..');

const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Не задана переменная ${name}. Скопируйте .env.example в .env и заполните её.`);
  }
  return value;
}

/** A number from .env. An empty or mistyped value is the usual one, not zero: `POST_MAX_CHARS=` would cut every post to nothing. */
function num(name: string, usual: number): number {
  const raw = process.env[name]?.trim();
  const given = raw ? Number(raw) : NaN;
  return Number.isFinite(given) && given >= 0 ? given : usual;
}

export const config = {
  databaseUrl: required('DATABASE_URL'),
  port: num('PORT', 8080),
  host: process.env.HOST ?? '127.0.0.1',
  defaultNiche: process.env.DEFAULT_NICHE ?? 'stories',
  /** Shared password for the panel. Required when HOST lets other machines in. */
  panelPassword: process.env.PANEL_PASSWORD ?? '',
  /** Set to 1 when the server sits behind a reverse proxy (Caddy) that adds HTTPS. */
  trustProxy: process.env.TRUST_PROXY === '1',
  migrationsDir: resolve(here, '../migrations'),
  panelDist: resolve(repoRoot, 'apps/panel/dist'),

  /** One browser profile per collector account lives here. Holds live sessions: never commit or share. */
  profilesDir: resolve(repoRoot, process.env.PROFILES_DIR ?? 'profiles'),
  /**
   * Browser the agents drive: empty = the Chromium that Playwright downloads,
   * "msedge" or "chrome" = the browser installed on the machine (the operator then signs in
   * to X in an ordinary window of it).
   */
  agentBrowserChannel: (process.env.AGENT_BROWSER_CHANNEL ?? '').trim(),
  /** Full path to that browser's program, only when it is not in the usual place. */
  agentBrowserPath: (process.env.AGENT_BROWSER_PATH ?? '').trim(),
  /** Agents run without a window by default; a Windows service has no desktop to show one on. */
  agentHeadless: (process.env.AGENT_HEADLESS ?? '1') !== '0',
  /** Pause between two tasks of one agent, seconds. */
  agentTaskPauseSeconds: num('AGENT_TASK_PAUSE_SECONDS', 20),
  /** How many screens an agent scrolls when it reads a source. */
  agentScrollScreens: num('AGENT_SCROLL_SCREENS', 5),
  /** How many screens an agent scrolls on a search page of X. */
  agentSearchScreens: num('AGENT_SEARCH_SCREENS', 3),

  /** "Is this story already on X": repeat the search this often, for this many days after the thread. */
  xCheckEveryHours: num('X_CHECK_EVERY_HOURS', 3),
  xCheckForDays: num('X_CHECK_FOR_DAYS', 3),

  /** worker.log, agent.log and report.txt are written here. */
  logsDir: resolve(repoRoot, process.env.LOG_DIR?.trim() || 'logs'),
  /** Times in report.txt are shown in this zone. */
  reportTimeZone: process.env.REPORT_TIMEZONE?.trim() || 'Europe/Warsaw',

  /** Cut clips are stored here. */
  mediaDir: resolve(repoRoot, process.env.MEDIA_DIR ?? 'media'),
  /** Daily copies of the database, see backup.ts. */
  backupDir: resolve(repoRoot, process.env.BACKUP_DIR?.trim() || 'backups'),
  /** A private git repository the copies are also sent to, see offsite.ts. Empty = they stay on this machine only. */
  backupGitUrl: process.env.BACKUP_GIT_URL?.trim() || '',
  /** Folder an outside collector drops JSON files of posts into; the dispatcher reads them. */
  inboxDir: resolve(repoRoot, process.env.INBOX_DIR?.trim() || 'inbox'),
  /** The team's own collector on this machine, http://127.0.0.1:5000; the tab "Сбор" then shows what it gathered. Empty = no such section. */
  parserUrl: process.env.PARSER_URL?.trim() || '',
  /** A new post from the inbox older than this many days is not taken; 0 = any age. */
  inboxMaxAgeDays: num('INBOX_MAX_AGE_DAYS', 3),
  /** A new post from the inbox with fewer views is not taken; 0 = any. */
  inboxMinViews: num('INBOX_MIN_VIEWS', 1000),
  /** Public service that gives a post by its link, see collect/bylink.ts. "off" = do not ask. */
  postReadUrl: process.env.POST_READ_URL?.trim() === 'off' ? '' : (process.env.POST_READ_URL?.trim() || 'https://api.fxtwitter.com').replace(/\/+$/, ''),
  /** Who is asked about an account when the service above does not find it. 'off' = nobody. */
  profileReadUrl: process.env.PROFILE_READ_URL?.trim() === 'off' ? '' : (process.env.PROFILE_READ_URL?.trim() || 'https://api.vxtwitter.com').replace(/\/+$/, ''),
  /** Python with the ddgs library, see web/search.ts. Empty = facts are searched for by the model itself. */
  webSearchPython: process.env.WEB_SEARCH_PYTHON?.trim() || '',
  webSearchBackend: process.env.WEB_SEARCH_BACKEND?.trim() || 'duckduckgo,brave,startpage,mojeek,yahoo',
  /** Heroes of a thread: "own" = names from the model, pages read by the panel (threads/leads.ts); "ai" = search agents on the web. */
  ownHeroSearch: (process.env.HERO_SEARCH?.trim() || 'own') !== 'ai',
  pgDumpCommand: process.env.PG_DUMP_COMMAND?.trim() || '',
  ytdlpCommand: process.env.YTDLP_COMMAND?.trim() || 'yt-dlp',
  /** Key of the YouTube Data API: searches then go through it, and yt-dlp only fetches. Empty = searches go through yt-dlp. */
  youtubeApiKey: process.env.YOUTUBE_API_KEY?.trim() || '',
  /** Full path to deno.exe when it is not on PATH: yt-dlp needs a JavaScript runtime for YouTube. */
  ytdlpJsRuntime: process.env.YTDLP_DENO_PATH?.trim() || '',
  ffmpegCommand: process.env.FFMPEG_COMMAND?.trim() || 'ffmpeg',
  ffprobeCommand: process.env.FFPROBE_COMMAND?.trim() || 'ffprobe',
  /** whisper.cpp and its model, see clips/speech.ts. Without them everything works as before, only own files stay without words. */
  whisperCommand: process.env.WHISPER_COMMAND?.trim() || fileURLToPath(new URL('../../../tools/whisper/bin/Release/whisper-cli.exe', import.meta.url)),
  whisperModel: process.env.WHISPER_MODEL?.trim() || fileURLToPath(new URL('../../../tools/whisper/ggml-large-v3-turbo-q5_0.bin', import.meta.url)),
  /** Longest text of a post. 280 for an ordinary X account. */
  postMaxChars: num('POST_MAX_CHARS', 280),
};
