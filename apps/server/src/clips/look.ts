/**
 * Looks at a video instead of reading its subtitles: downloads a small copy without sound,
 * makes sheets of frames from it and asks a model that sees pictures where the event is.
 *
 * At most three calls per video: one rough look, then a close one at each of the two places
 * it may point at, stopping at the first that shows the event whole and as it was filmed. Usually it is one or two.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCloseLookPrompt,
  buildRoughLookPrompt,
  closeLookSchema,
  closePlan,
  parseCloseLook,
  parseProbe,
  parseRoughLook,
  parseStills,
  probeArgs,
  roughLookSchema,
  roughPlan,
  sheetArgs,
  smallCopyArgs,
  subtitlesBetween,
  watchUrl,
  type FramePlan,
  type SeenAction,
  type Segment,
} from '@xdao/shared';
import { config } from '../config';
import { generateVisionJson } from '../llm';
import { withCookies } from './cookies';
import { youtube } from './gate';
import { fromPage } from './youtube';
import { run } from './cutter';

const DOWNLOAD_TIMEOUT_MS = 2 * 60_000;
const SHEETS_TIMEOUT_MS = 3 * 60_000;

/** A font for the seconds on the frames: ffmpeg on Windows does not find one by itself. */
export const FONTS = ['C:/Windows/Fonts/arialbd.ttf', 'C:/Windows/Fonts/arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];

export interface LookTarget {
  youtubeId: string;
  heroName: string;
  /** What a camera would have shown, one English sentence. */
  action: string;
  title: string | null;
  channel: string | null;
  segments: Segment[];
  /** Look only here: a video too long to be looked through whole. */
  stretch?: { startS: number; endS: number };
}

export type LookResult =
  /** The event is in the frame. */
  | { state: 'seen'; seen: SeenAction }
  /** Looked through, the event is not there. `what` is what was there instead, if a close look was made. */
  | { state: 'not-seen'; what: string | null; stills: boolean }
  /** The video is too long to look through without knowing where. */
  | { state: 'too-long' };

async function sheets(input: string, plan: FramePlan, offsetS: number, dir: string, prefix: string): Promise<Buffer[]> {
  const fontFile = FONTS.find((f) => existsSync(f));
  if (!fontFile) throw new Error('Не найден шрифт для подписи кадров.');
  const made = await run(config.ffmpegCommand, sheetArgs({ input, outPattern: join(dir, `${prefix}%02d.jpg`), plan, offsetS, fontFile }), SHEETS_TIMEOUT_MS, 'FFMPEG_COMMAND');
  const files = (await readdir(dir)).filter((f) => f.startsWith(prefix) && f.endsWith('.jpg')).sort();
  if (files.length === 0) throw new Error(`ffmpeg не сделал кадры: ${made.stderr.trim().split('\n').pop()?.slice(0, 300) || `код ${made.code}`}`);
  return Promise.all(files.map((f) => readFile(join(dir, f))));
}

export async function lookForAction(target: LookTarget): Promise<LookResult> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-look-'));
  try {
    const ffmpegLocation = /[\\/]/.test(config.ffmpegCommand) ? config.ffmpegCommand : undefined;
    const args = await fromPage(target.youtubeId, smallCopyArgs({ url: watchUrl(target.youtubeId), outTemplate: join(dir, 'small.%(ext)s'), stretch: target.stretch, ffmpegLocation }));
    const download = await youtube.through(() => withCookies((cookies) => run(
      config.ytdlpCommand,
      [
        '--ignore-config',
        ...cookies,
        ...(config.ytdlpJsRuntime ? ['--js-runtimes', `deno:${config.ytdlpJsRuntime}`] : []),
        ...args,
      ],
      DOWNLOAD_TIMEOUT_MS,
      'YTDLP_COMMAND',
    )));
    const file = (await readdir(dir)).find((f) => f.startsWith('small.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
    if (!file) {
      // yt-dlp ends without an error when the length did not pass the filter.
      if (download.code === 0 && !target.stretch) return { state: 'too-long' };
      throw new Error(`yt-dlp не скачал ролик для просмотра: ${(download.stderr.trim() || download.stdout.trim()).split('\n').pop()?.slice(0, 300) || `код ${download.code}`}`);
    }
    const input = join(dir, file);
    const probed = await run(config.ffprobeCommand, probeArgs(input), 60_000, 'FFPROBE_COMMAND');
    const durationS = parseProbe(JSON.parse(probed.stdout || 'null'))?.durationS ?? 0;
    if (durationS <= 0) throw new Error('Скачанная копия ролика не читается.');

    const offsetS = target.stretch ? Math.max(0, Math.floor(target.stretch.startS)) : 0;
    const about = { heroName: target.heroName, action: target.action, videoTitle: target.title, channel: target.channel };
    const rough = roughPlan(durationS);
    const roughAnswer = await generateVisionJson(buildRoughLookPrompt({ ...about, plan: rough }), await sheets(input, rough, offsetS, dir, 'a'), roughLookSchema(), true);

    let what: string | null = null;
    let part: SeenAction | null = null;
    for (const [i, place] of parseRoughLook(roughAnswer.text, offsetS, offsetS + durationS).entries()) {
      const plan = closePlan({ startS: place.startS - offsetS, endS: place.endS - offsetS }, rough);
      const piece = { fromS: plan.fromS + offsetS, toS: plan.toS + offsetS };
      const answer = await generateVisionJson(
        buildCloseLookPrompt({ ...about, plan, subtitles: subtitlesBetween(target.segments, piece.fromS - 30, piece.toS + 30) }),
        await sheets(input, plan, offsetS, dir, `b${i}-`),
        closeLookSchema(),
      );
      const close = parseCloseLook(answer.text, { fromS: piece.fromS, toS: offsetS + durationS });
      if (close.seen?.whole && close.seen.original) return { state: 'seen', seen: close.seen };
      part ??= close.seen;
      what ??= close.what;
    }
    return part ? { state: 'seen', seen: part } : { state: 'not-seen', what, stills: parseStills(roughAnswer.text) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
