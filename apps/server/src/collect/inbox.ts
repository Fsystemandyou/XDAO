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
import { collectorState, nicheMark, parseInboxFile, sourceOf, splitForIntake, type CollectorState, type IntakeFile, type RawPost } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { ingestPosts } from './ingest';
import { accountNiches } from './niches';

export interface InboxSweep {
  files: number;
  created: number;
  measured: number;
  skipped: number;
  /** New posts not taken: too old or with too few views. */
  filtered: number;
}

/** A file still being written is left for the next sweep. */
const SETTLE_MS = 3000;
/** A batch of posts is a few hundred kilobytes. A file far bigger is not one, and reading it would hold up everything else the dispatcher does. */
const LARGEST_FILE_BYTES = 20 * 1024 * 1024;

/**
 * The database refused the data itself (a value out of range, a broken text): asking again changes nothing,
 * and the file must not stay in the way of the ones behind it. A database that is away answers otherwise.
 */
const dataRefused = (err: unknown): boolean => /^(22|23)/.test(String((err as { code?: unknown } | null)?.code ?? ''));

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
type Store = (posts: RawPost[]) => Promise<Stored>;

interface Stored {
  created: number;
  measured: number;
  /** New posts left out by the intake rule, and one line saying why, for the note beside the file. */
  filtered?: number;
  filteredOld?: number;
  filterNote?: string;
}

/** One file as the journal keeps it. */
export interface InboxFile {
  name: string;
  broken: string | null;
  posts: number;
  created: number | null;
  measured: number | null;
  skipped: number;
  filtered: number;
  /** Of them too old. Null for a file that was not read. */
  filteredOld: number | null;
  noPicture: number;
  textCut: number;
}

export function describeFile(name: string, posts: RawPost[], skipped: number): InboxFile {
  return { name, broken: null, posts: posts.length, created: null, measured: null, skipped, filtered: 0, filteredOld: null, noPicture: posts.filter((p) => !p.media).length, textCut: posts.filter((p) => p.textCut).length };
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
  const result: InboxSweep = { files: 0, created: 0, measured: 0, skipped: 0, filtered: 0 };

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
    const putAway = async (reason: string) => {
      await writeFile(join(badDir, `${name}.error.txt`), reason).catch(() => undefined);
      await rename(path, join(badDir, name));
      await journal({ ...describeFile(name, [], 0), broken: reason });
      result.files++;
    };
    let parsed: ReturnType<typeof parseInboxFile>;
    let text: string;
    try {
      const { size } = await stat(path);
      if (size > LARGEST_FILE_BYTES) {
        await putAway(`Файл слишком большой: ${(size / 1_048_576).toFixed(1)} МБ при пределе ${LARGEST_FILE_BYTES / 1_048_576} МБ. Пришлите посты несколькими файлами.`);
        continue;
      }
      text = await readFile(path, 'utf8');
    } catch (err) {
      // Held by another program this moment (an antivirus, a copy still going): a good file, read on the next sweep.
      trouble ??= err;
      continue;
    }
    try {
      parsed = parseInboxFile(JSON.parse(text));
    } catch (err) {
      // Whatever a file holds, it must not stop the files behind it.
      await putAway(`Файл не разобран как JSON: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const { posts, errors } = parsed;
    let stored: Stored;
    try {
      stored = await store(posts);
      result.created += stored.created;
      result.measured += stored.measured;
      result.filtered += stored.filtered ?? 0;
    } catch (err) {
      if (dataRefused(err)) {
        await putAway(`База не приняла данные файла: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      // A database problem is not the file's fault: it stays in `taken` for the next sweep.
      trouble ??= err;
      continue;
    }
    result.skipped += errors.length;
    result.files++;
    const notes = stored.filterNote ? [stored.filterNote, ...errors] : errors;
    if (notes.length) await writeFile(join(doneDir, `${name}.skipped.txt`), notes.join('\n')).catch(() => undefined);
    await rename(path, join(doneDir, name));
    await journal({ ...describeFile(name, posts, errors.length), created: stored.created, measured: stored.measured, filtered: stored.filtered ?? 0, filteredOld: stored.filteredOld ?? 0 });
  }
  if (trouble && result.files === 0) throw trouble;
  return result;
}

export async function sweepInbox(): Promise<InboxSweep> {
  return sweepFolder(config.inboxDir, async (posts) => {
    const nicheId = await defaultNicheId();
    if (nicheId === null) throw new Error(`ниши ${config.defaultNiche} нет в базе`);
    const { rows } = await pool.query<{ id: string }>('select id from x_posts where id = any($1::text[])', [posts.map((p) => p.id)]);
    const rule = { maxAgeDays: config.inboxMaxAgeDays, minViews: config.inboxMinViews };
    const split = splitForIntake(posts, new Set(rows.map((r) => r.id)), rule);
    const stored = await ingestPosts(nicheId, null, split.taken);
    return { ...stored, filtered: split.old + split.few, filteredOld: split.old, filterNote: filterNote(split.old, split.few, rule) };
  }, SETTLE_MS, saveToJournal);
}

/** One line for the note beside a file; nothing when every post was taken. */
export function filterNote(old: number, few: number, rule: { maxAgeDays: number; minViews: number }): string | undefined {
  const parts = [
    old > 0 ? `${old} старше ${rule.maxAgeDays} суток` : '',
    few > 0 ? `${few} с просмотрами меньше ${rule.minViews}` : '',
  ].filter(Boolean);
  return parts.length ? `Новыми не взяты: ${parts.join(', ')}.` : undefined;
}

/** How many of the posts not taken were too old, out of the line above; null when it is not there. */
export function oldInNote(note: string): number | null {
  const line = /^Новыми не взяты: (.*)$/m.exec(note)?.[1];
  return line === undefined ? null : Number(/(\d+) старше/.exec(line)?.[1] ?? 0);
}

/** Files that came before the journal kept the reason: it stands in the note beside them. Read once. */
const oldByNote = new Map<string, number | null>();
async function filteredOldOf(r: { name: string; filtered: number; filtered_old: number | null }): Promise<number | null> {
  if (r.filtered_old !== null || r.filtered === 0) return r.filtered_old;
  if (!oldByNote.has(r.name)) oldByNote.set(r.name, await readFile(join(config.inboxDir, 'done', `${r.name}.skipped.txt`), 'utf8').then(oldInNote, () => null));
  return oldByNote.get(r.name)!;
}

/** What the collector did over two days; after a longer silence, at least when it was last heard. */
export async function loadCollector(nicheId: number): Promise<CollectorState> {
  const niches = await accountNiches(nicheId);
  const { rows } = await pool.query<{ name: string; received_at: Date; broken: string | null; posts: number; created: number | null; measured: number | null; filtered: number; filtered_old: number | null }>(
    `select name, received_at, broken, posts, created, measured, filtered, filtered_old from inbox_files
      where received_at > now() - interval '48 hours' or id = (select max(id) from inbox_files) order by received_at desc limit 2000`,
  );
  return collectorState(
    await Promise.all(rows.map(async (r) => ({ name: r.name, receivedAt: r.received_at.toISOString(), broken: r.broken, posts: r.posts, created: r.created, measured: r.measured, filtered: r.filtered, filteredOld: await filteredOldOf(r) }))),
    { maxAgeDays: config.inboxMaxAgeDays, minViews: config.inboxMinViews },
    Date.now(),
    (handle) => nicheMark(niches.get(handle.toLowerCase())),
  );
}

/** The last files from the journal, newest first. */
export async function loadFiles(count: number): Promise<IntakeFile[]> {
  const { rows } = await pool.query<{ name: string; received_at: Date; broken: string | null; posts: number; created: number | null; measured: number | null; skipped: number; filtered: number; no_picture: number; text_cut: number }>(
    'select name, received_at, broken, posts, created, measured, skipped, filtered, no_picture, text_cut from inbox_files order by received_at desc, id desc limit $1',
    [count],
  );
  return rows.map((r) => ({
    source: sourceOf(r.name),
    receivedAt: r.received_at.toISOString(),
    broken: r.broken,
    posts: r.posts,
    created: r.created,
    measured: r.measured,
    skipped: r.skipped,
    filtered: r.filtered,
    noPicture: r.no_picture,
    textCut: r.text_cut,
  }));
}

/** The journal is for the operator's eyes: trouble with it must not stop the intake. */
async function saveToJournal(f: InboxFile): Promise<void> {
  await pool
    .query(`insert into inbox_files (name, broken, posts, created, measured, skipped, filtered, no_picture, text_cut, filtered_old) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
      f.name,
      f.broken?.slice(0, 300) ?? null,
      f.posts,
      f.created,
      f.measured,
      f.skipped,
      f.filtered,
      f.noPicture,
      f.textCut,
      f.filteredOld,
    ])
    .catch((err: unknown) => console.error(`[входящие] журнал не записан: ${err instanceof Error ? err.message : String(err)}`));
}
