/**
 * A video the operator gives from their own computer: the way round when YouTube does not answer, and for
 * videos that are not on YouTube at all. The file lies in media/uploads for a month while its clip is in use:
 * the clip can then be cut anew with other edges. In the clips table its name stands where the YouTube id would.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { OWN_FILE, recordedFrom } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';

export const OWN_MAX_BYTES = 2 * 1024 ** 3;
/** A file nothing refers to is kept this long: its request may be on the way to the queue. */
const KEPT_MS = 3600_000;
const KEPT_USED_MS = 30 * 24 * 3600_000;

const uploadsDir = () => join(config.mediaDir, 'uploads');
export const ownPath = (id: string, dir = uploadsDir()) => join(dir, basename(id.slice(OWN_FILE.length)));

export class TooBig extends Error {}

/** Writes what comes to the disk as it comes. Nothing is left behind when it did not come whole. */
export async function writeWhole(body: Readable, path: string, maxBytes: number): Promise<void> {
  let bytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > maxBytes) done(new TooBig());
      else done(null, chunk);
    },
  });
  try {
    await pipeline(body, count, createWriteStream(path));
  } catch (err) {
    await rm(path, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Takes the operator's file for a hero and returns what to call it. */
export async function receive(candidateId: number, body: Readable, dir = uploadsDir(), maxBytes = OWN_MAX_BYTES, source: { youtubeId: string; startS: number } | null = null): Promise<string> {
  await mkdir(dir, { recursive: true });
  const id = `${OWN_FILE}${candidateId}-${Date.now()}${source ? recordedFrom(source.youtubeId, source.startS) : ''}.video`;
  await writeWhole(body, ownPath(id, dir), maxBytes);
  return id;
}

export const dropOwn = (id: string, dir = uploadsDir()) => rm(ownPath(id, dir), { force: true }).catch(() => undefined);

/** Removes the files whose clip was replaced or did not come out. */
export async function sweepOwn(): Promise<void> {
  const files = await readdir(uploadsDir()).catch(() => [] as string[]);
  if (files.length === 0) return;
  const { rows } = await pool.query<{ id: string }>(
    `select youtube_id as id from clips where verdict = 'ok' and youtube_id like $1
     union select instruction from post_jobs where state in ('queued', 'running') and kind = 'clip' and instruction like $1`,
    [`${OWN_FILE}%`],
  );
  const used = new Set(rows.map((r) => basename(ownPath(r.id))));
  for (const file of files) {
    const path = join(uploadsDir(), file);
    const at = (await stat(path).catch(() => null))?.mtimeMs;
    if (at !== undefined && Date.now() - at > (used.has(file) ? KEPT_USED_MS : KEPT_MS)) await rm(path, { force: true }).catch(() => undefined);
  }
}
