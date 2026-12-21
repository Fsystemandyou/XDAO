/**
 * The tab "Видео" beside editing: a video cut into parts, several videos joined into one, the sound alone as MP3,
 * and links to sites other than X and YouTube. Only command lines and parsing live here; running the tools is the server's job.
 */
import { DEFAULT_HEIGHT, parseStretch, parseTyped, SOURCE_MAX_S, VIDEO_HEIGHTS } from './videoedit';

export interface Stretch { startS: number; endS: number }

/** Ready lengths of a part, seconds. */
export const SPLIT_EVERY_S = [15, 30, 45, 60, 120, 180, 300, 600] as const;
export const PARTS_MAX = 100;
/** More parts than this, and the panel asks first. */
export const PARTS_ASK_OVER = 20;
export const JOIN_MAX = 50;
/** A tail shorter than this is not a part of its own: it goes to the one before. */
const PART_MIN_S = 1;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Equal parts from the start; the last one is what is left. */
export function splitEvery(durationS: number, everyS: number): Stretch[] {
  if (!(durationS > 0) || !(everyS > 0)) return [];
  const parts: Stretch[] = [];
  for (let startS = 0; startS < durationS - 1e-6; startS += everyS) parts.push({ startS: round3(startS), endS: round3(Math.min(durationS, startS + everyS)) });
  const last = parts.at(-1);
  if (parts.length > 1 && last && last.endS - last.startS < PART_MIN_S) {
    parts.pop();
    parts.at(-1)!.endS = last.endS;
  }
  return parts;
}

/** A length typed by hand: "40", "90с", "1:30", "2 мин", "1м30с". Null when it is not one. */
export function parseEvery(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, '').replace(',', '.');
  if (!t) return null;
  const mixed = /^(\d+(?:\.\d+)?)(?:м|мин|m|min)(?:(\d+(?:\.\d+)?)(?:с|сек|s|sec)?)?$/.exec(t);
  const seconds = /^(\d+(?:\.\d+)?)(?:с|сек|s|sec)$/.exec(t);
  const s = mixed ? Number(mixed[1]) * 60 + Number(mixed[2] ?? 0) : seconds ? Number(seconds[1]) : parseTyped(t);
  return s !== null && Number.isFinite(s) && s >= PART_MIN_S && s <= SOURCE_MAX_S ? s : null;
}

/** Several stretches typed by hand: "0:15-0:45, 1:00-1:12", or one per line. "1:00" alone means to the end. Null when any is unread. */
export function parseStretches(text: string): { startS: number; endS: number | null }[] | null {
  const all = text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (all.length === 0) return null;
  const read = all.map(parseStretch);
  return read.every((s) => s !== null) ? (read as { startS: number; endS: number | null }[]) : null;
}

/** Stretches as parts of this video: open ends go to its end. A string says why they do not fit. */
export function partsOf(stretches: { startS: number; endS: number | null }[], durationS: number): Stretch[] | string {
  if (stretches.length === 0) return 'Нет ни одного отрезка.';
  if (stretches.length > PARTS_MAX) return `Частей больше ${PARTS_MAX}. Возьмите отрезок длиннее.`;
  const parts: Stretch[] = [];
  for (const s of stretches) {
    const endS = Math.min(s.endS ?? durationS, durationS);
    if (s.startS >= durationS) return 'Один из отрезков начинается дальше конца ролика.';
    if (endS - s.startS < PART_MIN_S) return 'Один из отрезков короче секунды.';
    parts.push({ startS: round3(s.startS), endS: round3(endS) });
  }
  return parts;
}

/** A file from outside may only be a video itself, not a playlist that leads to other files or addresses. */
const ONLY_VIDEO = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mpegts,flv'];
const HEAD = ['-hide_banner', '-nostdin', '-y', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1'];

/** ffmpeg arguments for one part, frame-exact: it is encoded anew at a quality the eye cannot tell from the source. */
export function partArgs(input: string, part: Stretch, hasAudio: boolean, output: string): string[] {
  return [
    ...HEAD, ...ONLY_VIDEO, '-ss', String(part.startS), '-t', String(round3(part.endS - part.startS)), '-i', input,
    '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0'] : []), '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads', '8',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

/** What a video file is made of: files alike in all of it are joined without being encoded again. */
export interface PartKind { video: string; width: number; height: number; fps: string; audio: string | null }

export function partKind(json: unknown): PartKind | null {
  const streams = (json as { streams?: unknown } | null)?.streams;
  const all = Array.isArray(streams) ? (streams as Record<string, unknown>[]) : [];
  const v = all.find((s) => s.codec_type === 'video');
  const a = all.find((s) => s.codec_type === 'audio');
  if (!v || !(Number(v.width) > 0) || !(Number(v.height) > 0)) return null;
  return {
    video: [v.codec_name, v.profile, v.pix_fmt].join('/'),
    width: Number(v.width),
    height: Number(v.height),
    fps: String(v.r_frame_rate ?? ''),
    audio: a ? [a.codec_name, a.sample_rate, a.channels].join('/') : null,
  };
}

export const sameKind = (kinds: PartKind[]): boolean => kinds.every((k) => JSON.stringify(k) === JSON.stringify(kinds[0]));

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The common shape of a join: the size and the frame rate of the first video. */
export function joinTarget(first: PartKind): { width: number; height: number; fps: string } {
  const [num, den] = first.fps.split('/').map(Number);
  const rate = num! / (den || 1);
  return { width: even(first.width), height: even(first.height), fps: Number.isFinite(rate) && rate >= 10 && rate <= 60 ? first.fps : '30' };
}

const JOIN_RATE = 48000;

/** ffmpeg arguments that bring one video to the common shape: fitted with black edges, never stretched; silence where it has no sound. */
export function joinPartArgs(input: string, target: { width: number; height: number; fps: string }, hasAudio: boolean, durationS: number, output: string): string[] {
  const { width: w, height: h, fps } = target;
  return [
    ...HEAD, ...ONLY_VIDEO, '-i', input, ...(hasAudio ? [] : ['-f', 'lavfi', '-i', `anullsrc=r=${JOIN_RATE}:cl=stereo`]),
    '-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0', '-sn', '-dn', '-map_metadata', '-1',
    '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p`,
    // The sound is padded, and both are cut at the length of the video: "-shortest" lets the sound run on, and the error grows with every part.
    '-af', `aresample=${JOIN_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,apad`, '-t', String(round3(durationS)),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high', '-r', fps, '-video_track_timescale', '90000', '-threads', '8',
    '-c:a', 'aac', '-b:a', '192k', '-ar', String(JOIN_RATE), '-ac', '2',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

/** The list ffmpeg joins by: one file to a line. */
export const joinList = (paths: string[]): string => `${paths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')}\n`;

/** ffmpeg arguments that join files alike as they are. */
export function joinArgs(list: string, output: string): string[] {
  return [...HEAD, '-protocol_whitelist', 'file', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output];
}

/** ffmpeg arguments that give the sound of a video as MP3 on stdout. A steady bitrate: sent while made, the file has no header with its length, and players count it from the bitrate. */
export function mp3Args(input: string): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...ONLY_VIDEO, '-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1'];
}

export const readHeight = (raw: unknown): number => (VIDEO_HEIGHTS as readonly number[]).includes(Number(raw)) ? Number(raw) : DEFAULT_HEIGHT;

/* ---------- other sites ---------- */

const SITES: [RegExp, string][] = [
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)vimeo\.com$/, 'Vimeo'],
  [/(^|\.)reddit\.com$|^v\.redd\.it$/, 'Reddit'],
  [/(^|\.)facebook\.com$|^fb\.watch$/, 'Facebook'],
  [/(^|\.)twitch\.tv$/, 'Twitch'],
  [/(^|\.)dailymotion\.com$|^dai\.ly$/, 'Dailymotion'],
  [/(^|\.)rutube\.ru$/, 'Rutube'],
  [/(^|\.)vk\.com$|(^|\.)vkvideo\.ru$/, 'VK'],
  [/(^|\.)ok\.ru$/, 'OK'],
  [/(^|\.)streamable\.com$/, 'Streamable'],
  [/(^|\.)kick\.com$/, 'Kick'],
  [/(^|\.)bilibili\.com$/, 'Bilibili'],
];

/** A link to a video on a site the panel takes videos from. Only these: an address of any other kind is never fetched. */
export function parseVideoSite(input: string): { url: string; site: string } | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const site = SITES.find(([re]) => re.test(host))?.[1];
  return site ? { url: url.toString(), site } : null;
}

/** yt-dlp for a video on one of those sites. Its catch-all reader, which would fetch any page, is switched off. */
export function linkArgs(url: string, height: number, outTemplate: string, ffmpegLocation?: string): string[] {
  return [
    '--no-playlist', '--no-progress', '--socket-timeout', '30', '--retries', '3', '--ies', 'default,-generic',
    '-f', `bv*[height<=${height}]+ba/b[height<=${height}]/b`, '-S', 'res,vcodec:h264,acodec:aac',
    '--match-filters', 'duration<=?7200', '--max-filesize', '2G',
    '--merge-output-format', 'mp4', '--remux-video', 'mp4',
    ...(ffmpegLocation ? ['--ffmpeg-location', ffmpegLocation] : []),
    '-o', outTemplate, '--', url,
  ];
}
