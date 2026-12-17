/**
 * A copy of the database every six hours, made by the dispatcher: heroes, posts and what was paid for
 * in model calls cannot be collected again. BACKUP_DIR keeps the newest copies and one for each of the last days.
 * Bring one back with: pg_restore --clean --if-exists -d <database> <file>
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config';

const KEEP_DAYS = 7;
const KEEP_NEWEST = 4;
const EVERY_MS = 6 * 3_600_000;
const TIMEOUT_MS = 10 * 60_000;
const NAME = /^xdao-\d{4}-\d{2}-\d{2}-\d{4}\.dump$/;

export const isCopy = (name: string): boolean => NAME.test(name);

/** The copies to delete: all but the newest few and the last one of each of the last days there are copies for. Files with other names are somebody else's and stay. */
export function outdated(files: string[], newest = KEEP_NEWEST, days = KEEP_DAYS): string[] {
  const copies = files.filter((f) => NAME.test(f)).sort().reverse();
  const day = (f: string) => f.slice(0, 'xdao-2026-12-17'.length);
  const lastOfDay = copies.filter((f, i) => i === 0 || day(copies[i - 1]!) !== day(f)).slice(0, days);
  return copies.filter((f, i) => i >= newest && !lastOfDay.includes(f));
}

export function backupName(now: Date): string {
  const iso = now.toISOString();
  return `xdao-${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}.dump`;
}

/** pg_dump of the installed PostgreSQL: on Windows its folder is not on PATH. The newest version wins, it can read older servers. */
async function pgDump(): Promise<string> {
  if (config.pgDumpCommand) return config.pgDumpCommand;
  const root = 'C:/Program Files/PostgreSQL';
  if (process.platform !== 'win32' || !existsSync(root)) return 'pg_dump';
  const versions = (await readdir(root)).filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
  return versions.map((v) => `${root}/${v}/bin/pg_dump.exe`).find((p) => existsSync(p)) ?? 'pg_dump';
}

async function dump(file: string): Promise<void> {
  const url = new URL(config.databaseUrl);
  const command = await pgDump();
  // The password goes through the environment: arguments of a process can be read by everybody on the machine.
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
  const args = ['--format=custom', '--no-password', '--host', url.hostname, '--port', url.port || '5432', '--username', decodeURIComponent(url.username), '--file', file, url.pathname.slice(1)];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(err.trim().split('\n').pop()?.slice(0, 300) || `код ${code}`));
    });
  });
}

let triedAt = 0;

/** Makes a copy when the newest one is six hours old. Returns its name and size, or null when there was nothing to do. */
export async function backupWhenDue(): Promise<{ name: string; bytes: number } | null> {
  // A failure (no pg_dump, no space) is tried again in an hour, not every minute.
  if (Date.now() - triedAt < 3_600_000) return null;
  await mkdir(config.backupDir, { recursive: true });
  const newest = (await readdir(config.backupDir)).filter((f) => NAME.test(f)).sort().pop();
  if (newest && Date.now() - (await stat(join(config.backupDir, newest))).mtimeMs < EVERY_MS) return null;
  triedAt = Date.now();

  const name = backupName(new Date());
  const draft = join(config.backupDir, `${name}.part`);
  try {
    await dump(draft);
    // Only a finished copy gets the name of one.
    await rename(draft, join(config.backupDir, name));
  } catch (err) {
    await rm(draft, { force: true }).catch(() => undefined);
    throw err;
  }
  for (const old of outdated(await readdir(config.backupDir))) await rm(join(config.backupDir, old), { force: true });
  return { name, bytes: (await stat(join(config.backupDir, name))).size };
}
