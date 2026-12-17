/**
 * Inbox: posts collected elsewhere, handed to the panel as JSON files.
 *
 * An outside collector drops a file into the inbox folder; every couple of seconds the dispatcher
 * reads the new files, stores the posts (deduplicated) and runs the usual pipeline on them. The panel does
 * not collect anything itself. A processed file is moved to `done`, a broken one to `bad` with a
 * note beside it. See docs for the file format, or `inbox/example.json`.
 */
import { readdir, readFile, mkdir, rename, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseInboxFile, type IntakeFile, type RawPost } from '@xdao/shared';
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

let lastStamp = 0;

/** The time goes first in the name and never repeats: two files taken within one millisecond would overwrite each other. */
function stamp(name: string): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return `${new Date(lastStamp).toISOString().replace(/[:.]/g, '-')}-${name}`;
}

async function defaultNicheId(): Promise<number | null> {
  const { rows } = await pool.query<{ id: number }>('select id from niches where slug = $1', [config.defaultNiche]);
  return rows[0]?.id ?? null;
}

/** What becomes of the posts of one file: the database in the dispatcher, a plain function in tests. */
type Store = (posts: RawPost[]) => Promise<{ created: number; measured: number }>;

/** One file as the journal keeps it. */
export interface InboxFile {
  name: string;
  broken: string | null;
  posts: number;
  created: number | null;
  measured: number | null;
  skipped: number;
  noPicture: number;
  textCut: number;
}

export function describeFile(name: string, posts: RawPost[], skipped: number): InboxFile {
  return { name, broken: null, posts: posts.length, created: null, measured: null, skipped, noPicture: posts.filter((p) => !p.media).length, textCut: posts.filter((p) => p.textCut).length };
}

const jsonIn = async (dir: string) => (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.json')).sort();

/**
 * Takes the files of the folder. The collector writes every batch under the same name, so a file is
 * first moved away and only then read: a batch written meanwhile becomes a file of its own instead
 * of being carried off unread with the previous one.
 */
export async function sweepFolder(dir: string, store: Store, settleMs = SETTLE_MS, journal: (file: InboxFile) => Promise<void> = async () => undefined): Promise<InboxSweep> {
  const takenDir = join(dir, 'taken');
  const doneDir = join(dir, 'done');
  const badDir = join(dir, 'bad');
  const result: InboxSweep = { files: 0, created: 0, measured: 0, skipped: 0 };

  let names: string[];
  try {
    names = await jsonIn(dir);
  } catch {
    // No inbox folder yet: nothing to do.
    return result;
  }
  for (const d of [takenDir, doneDir, badDir]) await mkdir(d, { recursive: true });

  for (const name of names) {
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (!info.isFile() || Date.now() - info.mtimeMs < settleMs) continue;
      await rename(path, join(takenDir, stamp(name)));
    } catch {
      // Vanished, or the collector holds it open: the next sweep looks again.
    }
  }

  // Also what an earlier sweep took but could not store.
  let trouble: unknown = null;
  for (const name of await jsonIn(takenDir)) {
    const path = join(takenDir, name);
    const text = await readFile(path, 'utf8');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      const reason = `Файл не разобран как JSON: ${err instanceof Error ? err.message : String(err)}`;
      await writeFile(join(badDir, `${name}.error.txt`), reason).catch(() => undefined);
      await rename(path, join(badDir, name));
      await journal({ ...describeFile(name, [], 0), broken: reason });
      result.files++;
      continue;
    }

    const { posts, errors } = parseInboxFile(raw);
    let stored: Awaited<ReturnType<Store>>;
    try {
      stored = await store(posts);
      result.created += stored.created;
      result.measured += stored.measured;
    } catch (err) {
      // A database problem is not the file's fault: it stays in `taken` for the next sweep.
      trouble ??= err;
      continue;
    }
    result.skipped += errors.length;
    result.files++;
    if (errors.length) await writeFile(join(doneDir, `${name}.skipped.txt`), errors.join('\n')).catch(() => undefined);
    await rename(path, join(doneDir, name));
    await journal({ ...describeFile(name, posts, errors.length), ...stored });
  }
  if (trouble && result.files === 0) throw trouble;
  return result;
}

export async function sweepInbox(): Promise<InboxSweep> {
  return sweepFolder(config.inboxDir, async (posts) => {
    const nicheId = await defaultNicheId();
    if (nicheId === null) throw new Error(`ниши ${config.defaultNiche} нет в базе`);
    return ingestPosts(nicheId, null, posts);
  }, SETTLE_MS, saveToJournal);
}

/** The last files from the journal, newest first. */
export async function loadFiles(count: number): Promise<IntakeFile[]> {
  const { rows } = await pool.query<{ received_at: Date; broken: string | null; posts: number; created: number | null; measured: number | null; skipped: number; no_picture: number; text_cut: number }>(
    'select received_at, broken, posts, created, measured, skipped, no_picture, text_cut from inbox_files order by received_at desc, id desc limit $1',
    [count],
  );
  return rows.map((r) => ({
    receivedAt: r.received_at.toISOString(),
    broken: r.broken,
    posts: r.posts,
    created: r.created,
    measured: r.measured,
    skipped: r.skipped,
    noPicture: r.no_picture,
    textCut: r.text_cut,
  }));
}

/** The journal is for the operator's eyes: trouble with it must not stop the intake. */
async function saveToJournal(f: InboxFile): Promise<void> {
  await pool
    .query(`insert into inbox_files (name, broken, posts, created, measured, skipped, no_picture, text_cut) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      f.name,
      f.broken?.slice(0, 300) ?? null,
      f.posts,
      f.created,
      f.measured,
      f.skipped,
      f.noPicture,
      f.textCut,
    ])
    .catch((err: unknown) => console.error(`[входящие] журнал не записан: ${err instanceof Error ? err.message : String(err)}`));
}
