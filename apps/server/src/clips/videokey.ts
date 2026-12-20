/**
 * The key of Google's Gemini API that videos are watched with. The operator puts it into the panel, it is kept in
 * .env on this machine and is never sent back to a browser or printed. Read from the file itself: the panel writes
 * it, the dispatcher uses it, and neither needs a restart. The name keeps it away from helper programs, see childenv.ts.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { repoRoot } from '../config';

const NAME = 'VIDEO_API_KEY';
const FILE = resolve(repoRoot, '.env');

let known: { at: number; key: string } | null = null;

export function videoKey(file = FILE): string {
  try {
    const at = statSync(file).mtimeMs;
    if (file !== FILE || known?.at !== at) {
      const key = parseEnv(readFileSync(file, 'utf8'))[NAME]?.trim() ?? '';
      if (file !== FILE) return key;
      known = { at, key };
    }
    return known!.key;
  } catch {
    return '';
  }
}

export const looksLikeKey = (key: string) => /^[A-Za-z0-9._-]{20,200}$/.test(key);

/** Every old line goes, one new stays; everything else in the file is left as it is. */
export function saveVideoKey(key: string, file = FILE): void {
  if (!looksLikeKey(key)) throw new Error('Не похоже на ключ.');
  const text = readFileSync(file, 'utf8');
  const end = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/).filter((l) => !new RegExp(`^\\s*(export\\s+)?${NAME}\\s*=`).test(l));
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  // Into the same file, not a new one in its place: it keeps its own access rights.
  writeFileSync(file, [...lines, `${NAME}=${key}`, ''].join(end));
}
