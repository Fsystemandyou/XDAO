/**
 * The copies of the database, kept away from this machine: in a private git repository of the owner.
 * The branch "backups" always holds one commit with the copies that BACKUP_DIR has now, so it does
 * not grow with time. Off until BACKUP_GIT_URL is set. Git signs in with what is stored on the machine.
 */
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BRANCH = 'backups';
const TIMEOUT_MS = 5 * 60_000;
const RETRY_MS = 3_600_000;
/** Says which copy was the newest one when they were last sent. */
export const SENT_MARK = '.sent';

async function git(cwd: string, ...args: string[]): Promise<void> {
  // Nobody is there to answer a question: a missing sign-in has to fail at once.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  await new Promise<void>((resolve, reject) => {
    const child = spawn('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], timeout: TIMEOUT_MS });
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`git ${args[0]}: ${err.trim().split('\n').pop()?.slice(0, 200) || `код ${code}`}`))));
  });
}

/** "owner/name" of a repository on GitHub, or null for any other address. */
export function githubRepo(url: string): string | null {
  return /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;
}

/** A repository that opens without signing in is public: the database must never get there. */
async function refuseIfPublic(url: string): Promise<void> {
  const repo = githubRepo(url);
  if (!repo) return;
  const res = await fetch(`https://github.com/${repo}`, { method: 'HEAD', headers: { 'user-agent': 'repo-check/1.0' }, signal: AbortSignal.timeout(20_000) });
  if (res.status !== 404) throw new Error(res.ok ? 'репозиторий открыт для всех, копия базы туда не отправляется' : `не удалось убедиться, что репозиторий закрытый (ответ ${res.status})`);
}

let triedAt = 0;

/** Sends the copies when there is a new one. Returns how many went, or null when there was nothing to do. */
export async function sendCopies(dir: string, url: string, isCopy: (name: string) => boolean): Promise<number | null> {
  if (!url || Date.now() - triedAt < RETRY_MS) return null;
  const copies = (await readdir(dir).catch(() => [] as string[])).filter(isCopy).sort();
  const newest = copies.at(-1);
  if (!newest || (await readFile(join(dir, SENT_MARK), 'utf8').catch(() => '')) === newest) return null;
  triedAt = Date.now();

  await refuseIfPublic(url);
  const work = await mkdtemp(join(tmpdir(), 'xdao-copies-'));
  try {
    for (const name of copies) await copyFile(join(dir, name), join(work, name));
    await git(work, 'init', '--quiet', `--initial-branch=${BRANCH}`);
    await git(work, 'add', '--all');
    await git(work, '-c', 'user.name=backup', '-c', 'user.email=backup@localhost', 'commit', '--quiet', '-m', newest);
    await git(work, 'push', '--quiet', '--force', url, `${BRANCH}:${BRANCH}`);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
  await writeFile(join(dir, SENT_MARK), newest);
  triedAt = 0;
  return copies.length;
}
