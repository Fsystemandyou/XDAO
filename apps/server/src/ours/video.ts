/** Looks at the video of a post: a small copy is fetched, turned into sheets of frames, listened to, described and thrown away. */
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildVideoPrompt, parseProbe, parseVideo, probeArgs, sheetArgs, videoPlans, videoSchema } from '@xdao/shared';
import { run } from '../clips/cutter';
import { FONTS } from '../clips/look';
import { canHear, hear } from '../clips/speech';
import { config } from '../config';
import { generateVisionJson } from '../llm';

const MAX_S = 15 * 60;
const MAX_BYTES = 80 * 1024 * 1024;
/** Only the beginning is listened to: it decides whether people stay, and the operator waits for the answer. */
const HEARD_S = 60;

/** Null with too heavy a file or one the server does not give. */
async function fetchCopy(url: string, dir: string): Promise<string | null> {
  if (!/^https:\/\/video\.twimg\.com\//.test(url)) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000), redirect: 'error' });
  if (!res.ok || !res.body || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  const file = join(dir, 'video.mp4');
  let got = 0;
  await pipeline(
    Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
    async function* (source: AsyncIterable<Buffer>) {
      for await (const piece of source) {
        got += piece.length;
        if (got > MAX_BYTES) throw new Error('Видео слишком большое.');
        yield piece;
      }
    },
    createWriteStream(file),
  );
  return file;
}

/** What is seen and said in the video, in Russian; null when it could not be looked at. */
export async function lookAtPostVideo(url: string, text: string, listen: boolean): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-look-'));
  try {
    const file = await fetchCopy(url, dir);
    const fontFile = FONTS.find((f) => existsSync(f));
    if (!file || !fontFile) return null;
    const probe = parseProbe(JSON.parse((await run(config.ffprobeCommand, probeArgs(file), 60_000, 'FFPROBE_COMMAND')).stdout || 'null'));
    if (!probe || probe.durationS <= 0 || probe.durationS > MAX_S) return null;
    const plans = videoPlans(probe.durationS, probe.width, probe.height);
    for (const [i, plan] of plans.entries()) {
      await run(config.ffmpegCommand, sheetArgs({ input: file, outPattern: join(dir, `s${i}-%02d.jpg`), plan, offsetS: 0, fontFile }), 2 * 60_000, 'FFMPEG_COMMAND');
    }
    const made = (await readdir(dir)).sort();
    const sheets = plans.flatMap((_, i) => made.find((f) => f.startsWith(`s${i}-`)) ?? []);
    if (sheets.length === 0) return null;
    // Music and silence give nothing; a failure to hear must not cost the look.
    const words = listen && canHear() ? await hear(file, Math.min(probe.durationS, HEARD_S), undefined, HEARD_S).then((h) => h.segments.map((s) => s.text).join(' ').trim(), () => '') : '';
    const images = await Promise.all(sheets.map((f) => readFile(join(dir, f))));
    const answer = await generateVisionJson(buildVideoPrompt({ text, durationS: probe.durationS, sheets: sheets.length, words }), images, videoSchema());
    const seen = parseVideo(answer.text, probe.durationS);
    return seen && words ? `${seen} Слышно: «${words.slice(0, 300)}${words.length > 300 ? '…' : ''}»` : seen;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
