/**
 * A still of a cut clip for its card. A list shows dozens of clips: a picture costs the browser far less than a player,
 * and the file itself is asked for only when the clip is played.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { config } from '../config';
import { clipsDir, run } from './cutter';
import { lastLine } from './lastline';

const POSTER_TIMEOUT_MS = 30_000;
/** The longer side, px: enough for a card on a dense screen. */
const POSTER_SIDE = 640;

export const postersDir = () => join(config.mediaDir, 'posters');

/** The still is kept beside the clips under the clip's name and size: a clip cut anew gets a new one. */
export const posterName = (clipPath: string, bytes: number) => `${basename(clipPath).replace(/\.[^.]+$/, '')}@${bytes}.jpg`;

/** One frame, scaled down, as JPEG. A moment after the start: the very first frame is often black. */
export function posterArgs(input: string, output: string, atS: number): string[] {
  const scale = `scale=w=${POSTER_SIDE}:h=${POSTER_SIDE}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
  return ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(atS), '-i', input, '-frames:v', '1', '-vf', scale, '-q:v', '4', output];
}

/** Stills being made now: a list asks for many at once, and the same one twice. */
const making = new Map<string, Promise<string | null>>();
/** ffmpeg runs one at a time: the server's processor also cuts clips. */
let line: Promise<unknown> = Promise.resolve();

/** Path of the clip's still, made on the first call. Null when ffmpeg could not make it. */
export function clipPoster(clip: { path: string; bytes: number }): Promise<string | null> {
  const out = join(postersDir(), posterName(clip.path, clip.bytes));
  if (existsSync(out)) return Promise.resolve(out);
  const going = making.get(out);
  if (going) return going;
  const made = (line = line.then(() => make(clip.path, out))) as Promise<string | null>;
  making.set(out, made);
  void made.finally(() => making.delete(out));
  return made;
}

async function make(input: string, out: string): Promise<string | null> {
  try {
    await mkdir(postersDir(), { recursive: true });
    // Written under another name first: a half-written file must never be served as the still.
    const draft = `${out}.part.jpg`;
    for (const atS of [0.5, 0]) {
      const done = await run(config.ffmpegCommand, posterArgs(input, draft, atS), POSTER_TIMEOUT_MS, 'FFMPEG_COMMAND');
      if (done.code === 0 && existsSync(draft)) {
        await rename(draft, out);
        return out;
      }
      console.error(`[клипы] кадр для карточки ${basename(input)}: ${lastLine(done.stderr) || `код ${done.code}`}`);
    }
    await rm(draft, { force: true });
    return null;
  } catch (err) {
    console.error(`[клипы] кадр для карточки ${basename(input)}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Removes the stills of clips that are no longer there. Returns how many. */
export async function sweepPosters(): Promise<number> {
  let removed = 0;
  for (const name of await readdir(postersDir()).catch(() => [] as string[])) {
    const clip = name.split('@')[0]!;
    if (existsSync(join(clipsDir(), `${clip}.mp4`))) continue;
    await rm(join(postersDir(), name), { force: true }).catch(() => undefined);
    removed += 1;
  }
  return removed;
}
