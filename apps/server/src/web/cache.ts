/**
 * What was already read (articles, subtitles), kept on the disk for some days. Wikipedia gives a program without a contact
 * address about ten pages a minute, and the same people come up in every round, in other threads and
 * again when the post is written. Trouble with the cache never breaks the reading itself.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

const pack = promisify(gzip);
const unpack = promisify(gunzip);

export class DiskCache {
  private puts = 0;

  constructor(
    private readonly dir: string,
    private readonly keepMs: number,
    private readonly maxFiles: number,
  ) {}

  private file(key: string): string {
    return join(this.dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.gz`);
  }

  /** undefined = not here, or too old. */
  async get<T>(key: string): Promise<T | undefined> {
    try {
      const file = this.file(key);
      if (Date.now() - (await stat(file)).mtimeMs > this.keepMs) return undefined;
      return JSON.parse((await unpack(await readFile(file))).toString('utf8')) as T;
    } catch {
      return undefined;
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(this.file(key), await pack(JSON.stringify(value)));
      if (this.puts++ % 50 === 0) await this.prune();
    } catch {
      // A full disk: the next reading asks Wikipedia again.
    }
  }

  private async prune(): Promise<void> {
    // One file that is busy this moment (Windows holds a file that was just written) must not leave the whole folder unpruned: it is skipped.
    const all = await Promise.all(
      (await readdir(this.dir)).filter((f) => f.endsWith('.gz')).map(async (f) => ({ path: join(this.dir, f), at: await stat(join(this.dir, f)).then((s) => s.mtimeMs, () => null) })),
    );
    const files = all.filter((f): f is { path: string; at: number } => f.at !== null);
    files.sort((a, b) => b.at - a.at);
    for (const [i, f] of files.entries()) {
      if (i >= this.maxFiles || Date.now() - f.at > this.keepMs) await rm(f.path, { force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
    }
  }
}
