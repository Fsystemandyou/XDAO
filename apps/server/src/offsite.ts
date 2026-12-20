/**
 * The copies of the database, kept away from this machine: in a private git repository of the owner.
 * The branch "backups" always holds one commit with the copies that BACKUP_DIR has now, so it does
 * not grow with time. Off until BACKUP_GIT_URL is set. Git signs in with what is stored on the machine.
 */
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killTree } from './killtree';

const BRANCH = 'backups';
const REMOTE = 'copies';
const TIMEOUT_MS = 5 * 60_000;
const RETRY_MS = 3_600_000;
/** Says which copy was the newest one when they were last sent. */
export const SENT_MARK = '.sent';

async function git(cwd: string, ...args: string[]): Promise<void> {
  // Nobody is there to answer a question: a missing sign-in has to fail at once.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  await new Promise<void>((resolve, reject) => {
    const child = spawn('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    let late = false;
    // On Windows "git" is a launcher: ending it alone leaves the real git holding the output open, and
    // this promise, and with it the dispatcher's whole round of work, would wait for a stalled push for ever.
    const timer = setTimeout(() => {
      late = true;
      killTree(child);
    }, TIMEOUT_MS);
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) reject(new Error(`git ${args[0]}: нет ответа за ${TIMEOUT_MS / 60_000} минут`));
      else if (code === 0) resolve();
      else reject(new Error(`git ${args[0]}: ${err.trim().split('\n').pop()?.slice(0, 200) || `код ${code}`}`));
    });
  });
}

/**
 * "owner/name" of a repository on GitHub, or null for any other address. Every way git writes such an address counts:
 * with a key or a name before the host (the usual way on a server nobody sits at), over ssh://, with www, in capitals.
 * An address this did not know was simply not checked, and a copy of the database could go to an open repository.
 */
export function githubRepo(url: string): string | null {
  const there = github(url);
  // Repositories live under these names only. Another one (gist.github.com) keeps something else, which
  // cannot be looked at the same way: not read here means refused by the caller.
  if (!there || !/^(?:www\.|ssh\.)?github\.com\.?$/i.test(there.host)) return null;
  // A repository's wiki is as open as the repository: it is the repository that is looked at.
  return /^\/?([\w.-]+\/[\w.-]+?)(?:\.wiki)?(?:\.git)?\/?$/i.exec(there.path)?.[1] ?? null;
}

/**
 * What follows the host in an address that leads to GitHub, or null when the host is another one. Told by the host
 * alone: "github.com" in a folder name or in a path on another server is not GitHub.
 */
export const githubPath = (url: string): string | null => github(url)?.path ?? null;

function github(url: string): { host: string; path: string } | null {
  const address = url.trim();
  // The short form, with or without a name before the host, and GitHub's other names (ssh.github.com for port 443).
  const short = /^(?:[\w.-]+@)?((?:[\w-]+\.)*github\.com\.?):(?!\/\/)(.*)$/i.exec(address);
  if (short) return { host: short[1]!, path: short[2]! };
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return null;
  }
  return /(?:^|\.)github\.com\.?$/i.test(parsed.hostname) ? { host: parsed.hostname, path: parsed.pathname } : null;
}

/** What a command prints, or nothing when it is not there, fails or takes long. It only reads settings. */
const said = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30_000, windowsHide: true, cwd: tmpdir(), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out) => resolve(err ? '' : String(out)));
  });

/**
 * The address as git will really use it. Its settings may rewrite an address ("insteadOf"), and ssh may know a
 * host by a short name of its own: "git@backup:a/b.git" can be GitHub, and nothing in the words says so.
 */
export async function asGitSeesIt(url: string, ask: (cmd: string, args: string[]) => Promise<string> = said, work?: string): Promise<string> {
  // From the folder the copies are sent from, where the address is already set as the place to send to: git has
  // rules of its own for sending ("pushInsteadOf"), and only this question follows them.
  const asked = work ? ['-C', work, 'remote', 'get-url', '--push', REMOTE] : ['ls-remote', '--get-url', url];
  const told = (await ask('git', asked)).trim();
  // Where the copies are about to go, "git did not say" is not "the address as written": not known means not sent.
  if (work && !told) throw new Error('git не ответил, куда уйдёт копия базы; не проверено, значит не отправлено');
  let address = told || url.trim();
  const real = async (host: string) => /^hostname\s+(\S+)/im.exec(await ask('ssh', ['-G', host]))?.[1] ?? host;
  // One letter before the colon is a drive of this machine, not a host.
  const short = /^((?:[\w.-]+@)?)([\w.-]{2,}):(?!\/\/)(.*)$/.exec(address);
  if (short) return `${short[1]}${await real(short[2]!)}:${short[3]}`;
  try {
    const parsed = new URL(address);
    if (/^(?:ssh|git\+ssh):$/.test(parsed.protocol)) {
      parsed.hostname = await real(parsed.hostname);
      address = parsed.toString();
    }
  } catch {
    // Not an address of that kind: a folder.
  }
  return address;
}

/** A repository that opens without signing in is public: the database must never get there. */
async function refuseIfPublic(given: string, work: string): Promise<void> {
  const url = await asGitSeesIt(given, said, work);
  const repo = githubRepo(url);
  // GitHub by the look of it, but not an address this can read: not checked means not sent.
  if (!repo && githubPath(url) !== null) throw new Error('адрес репозитория на GitHub не разобрать, проверить его нельзя, копия базы туда не отправляется');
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

  const work = await mkdtemp(join(tmpdir(), 'xdao-copies-'));
  try {
    await git(work, 'init', '--quiet', `--initial-branch=${BRANCH}`);
    await git(work, 'remote', 'add', REMOTE, url);
    // Before anything of the database is in this folder.
    await refuseIfPublic(url, work);
    for (const name of copies) await copyFile(join(dir, name), join(work, name));
    await git(work, 'add', '--all');
    await git(work, '-c', 'user.name=backup', '-c', 'user.email=backup@localhost', 'commit', '--quiet', '-m', newest);
    await git(work, 'push', '--quiet', '--force', REMOTE, `${BRANCH}:${BRANCH}`);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
  await writeFile(join(dir, SENT_MARK), newest);
  triedAt = 0;
  return copies.length;
}
