/**
 * Inbox: posts collected elsewhere, handed to the panel as JSON files.
 *
 * An outside collector drops a file into the inbox folder; once a minute the dispatcher reads the
 * new files, stores the posts (deduplicated) and runs the usual pipeline on them. The panel does
 * not collect anything itself. A processed file is moved to `done`, a broken one to `bad` with a
 * note beside it. See docs for the file format, or `inbox/example.json`.
 */
import { readdir, readFile, mkdir, rename, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseInboxFile } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { ingestPosts } from './ingest';

export interface InboxSweep {
  files: number;
  created: number;
  measured: number;
  skipped: number;
}

/** A file still being written is left for the next sweep. */
const SETTLE_MS = 3000;

function stamp(name: string): string {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}`;
}

async function defaultNicheId(): Promise<number | null> {
  const { rows } = await pool.query<{ id: number }>('select id from niches where slug = $1', [config.defaultNiche]);
  return rows[0]?.id ?? null;
}

export async function sweepInbox(): Promise<InboxSweep> {
  const dir = config.inboxDir;
  const doneDir = join(dir, 'done');
  const badDir = join(dir, 'bad');
  const result: InboxSweep = { files: 0, created: 0, measured: 0, skipped: 0 };

  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.json'));
  } catch {
    // No inbox folder yet: nothing to do. It is made the first time a file appears.
    return result;
  }
  if (names.length === 0) return result;

  const nicheId = await defaultNicheId();
  if (nicheId === null) return result;
  await mkdir(doneDir, { recursive: true });
  await mkdir(badDir, { recursive: true });

  for (const name of names.sort()) {
    const path = join(dir, name);
    let text: string;
    try {
      const info = await stat(path);
      if (!info.isFile() || Date.now() - info.mtimeMs < SETTLE_MS) continue;
      text = await readFile(path, 'utf8');
    } catch {
      continue; // moved or vanished between listing and reading
    }

    const fail = async (reason: string) => {
      await writeFile(join(badDir, `${name}.error.txt`), reason).catch(() => undefined);
      await rename(path, join(badDir, stamp(name))).catch(() => undefined);
    };

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      await fail(`Файл не разобран как JSON: ${err instanceof Error ? err.message : String(err)}`);
      result.files++;
      continue;
    }

    const { posts, errors } = parseInboxFile(raw);
    // A database problem is not the file's fault: leave it in place and let the next sweep try again.
    const stored = await ingestPosts(nicheId, null, posts);
    const dest = stamp(name);
    result.created += stored.created;
    result.measured += stored.measured;
    result.skipped += errors.length;
    result.files++;
    if (errors.length) await writeFile(join(doneDir, `${dest}.skipped.txt`), errors.join('\n')).catch(() => undefined);
    await rename(path, join(doneDir, dest)).catch(() => undefined);
  }
  return result;
}
