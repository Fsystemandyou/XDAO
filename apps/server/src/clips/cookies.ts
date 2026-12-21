/**
 * Cookies of a YouTube account, as the operator's own bot uses them: YouTube asks this server to sign in before it gives
 * a video, and with the cookies of a signed-in browser yt-dlp is signed in. The operator puts the file in himself
 * (the tab "Видео"); it is kept in secrets/ outside git, never shown, never logged, never sent anywhere but YouTube.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { repoRoot } from '../config';

export const COOKIES_MAX_BYTES = 1024 * 1024;

const cookiesPath = () => process.env.YOUTUBE_COOKIES_FILE?.trim() || resolve(repoRoot, 'secrets', 'youtube-cookies.txt');

export const hasCookies = (): boolean => existsSync(cookiesPath());

/** Names of the cookies that only a signed-in browser has. Only the names are looked at. */
const SIGNED_IN = /^(SID|__Secure-1PSID|__Secure-3PSID|LOGIN_INFO|SAPISID)$/;

/**
 * The file as the browser extension writes it ("Netscape" cookies.txt): a line per cookie, seven parts split by tabs.
 * Returns the text to keep, or why it is not taken.
 */
export function readCookies(bytes: Buffer): { text: string } | { problem: string } {
  if (bytes.length === 0 || bytes.length > COOKIES_MAX_BYTES) return { problem: 'Это не файл cookies: он пустой или слишком большой.' };
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^#HttpOnly_/, ''))
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split('\t'));
  if (lines.length === 0 || lines.some((parts) => parts.length !== 7)) return { problem: 'Это не файл cookies. Нужен cookies.txt из расширения «Get cookies.txt LOCALLY».' };
  const youtube = lines.filter((parts) => /(^|\.)youtube\.com$/i.test(parts[0]!));
  if (youtube.length === 0) return { problem: 'В файле нет cookies YouTube. Экспортируйте их на странице youtube.com.' };
  if (!youtube.some((parts) => SIGNED_IN.test(parts[5]!))) return { problem: 'В этих cookies вход в аккаунт не выполнен. Войдите в YouTube в браузере и экспортируйте ещё раз.' };
  return { text: text.endsWith('\n') ? text : `${text}\n` };
}

export async function saveCookies(text: string): Promise<void> {
  const path = cookiesPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode: 0o600 });
}

export const dropCookies = () => rm(cookiesPath(), { force: true });

/**
 * Runs one yt-dlp with the cookies, if there are any. yt-dlp writes the cookies back when it ends; two at once
 * would spoil the one file, so each gets a copy of its own.
 */
export async function withCookies<T>(work: (args: string[]) => Promise<T>): Promise<T> {
  if (!hasCookies()) return work([]);
  const copy = join(tmpdir(), `xdao-yt-${randomBytes(6).toString('hex')}.txt`);
  try {
    await copyFile(cookiesPath(), copy);
    return await work(['--cookies', copy]);
  } finally {
    await rm(copy, { force: true });
  }
}
