import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Working folders of this project in the temp directory: cuts, frames, subtitles, model calls, previews of a look, copies of the database. */
const OURS = /^xdao-(cut|look|subs|llm|style|copies|hear|video)-/;
/** No job runs this long, so an older folder was left by a program that was killed. */
const OLD_MS = 6 * 3600_000;

/** Removes the working folders of killed jobs; a cut video can weigh hundreds of megabytes. Returns how many. */
export async function sweepLeftovers(dir = tmpdir(), now = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!OURS.test(name)) continue;
    const path = join(dir, name);
    try {
      if (now - (await stat(path)).mtimeMs < OLD_MS) continue;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Somebody still holds it: next time.
    }
  }
  return removed;
}
