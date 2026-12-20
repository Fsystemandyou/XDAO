/**
 * Preparing the clip file: which piece to download, how to encode it for X,
 * and how to tell from ffprobe/ffmpeg output whether the file is usable.
 * Only command lines and parsing live here; running the tools is the server's job.
 */

/** What X accepts from an ordinary account, and the size we encode to. */
export const X_VIDEO = {
  maxSeconds: 140,
  maxBytes: 512 * 1024 * 1024,
  maxWidth: 1280,
  maxHeight: 720,
  maxFps: 30,
  /** Below this height the picture is not worth posting. */
  minHeight: 360,
} as const;

/** yt-dlp arguments that fetch only the needed stretch, at most 720p. */
export function downloadArgs(req: { url: string; startS: number; endS: number; outTemplate: string; ffmpegLocation?: string }): string[] {
  const args = [
    '--no-playlist',
    '-f', `bv*[height<=${X_VIDEO.maxHeight}]+ba/b[height<=${X_VIDEO.maxHeight}]/b`,
    // The original language and the full size first, then the streamed (HLS) copy: YouTube slows the
    // reading of a stretch from the ordinary files down to nothing, the streamed copy comes at once.
    '-S', 'lang,res,proto:m3u8,vcodec:h264',
    '--download-sections', `*${Math.max(0, Math.round(req.startS * 100) / 100)}-${Math.round(req.endS * 100) / 100}`,
    '--force-keyframes-at-cuts',
    '--merge-output-format', 'mkv',
    '-o', req.outTemplate,
  ];
  if (req.ffmpegLocation) args.push('--ffmpeg-location', req.ffmpegLocation);
  args.push(req.url);
  return args;
}

/** A file from outside may only be a video itself, not a playlist that leads to other files or addresses. */
const ONLY_VIDEO = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mpegts,flv'];

/**
 * ffmpeg arguments for the final file: H.264 + AAC in MP4, at most 1280x720 and
 * 30 frames, playable from the first byte. Tags, chapters and encoder marks of
 * the source are not carried over. With a stretch the input is an own file of the operator and only
 * that part is taken.
 */
export function encodeArgs(input: string, output: string, stretch?: { startS: number; endS: number }): string[] {
  const scale = `scale=w='min(${X_VIDEO.maxWidth},iw)':h='min(${X_VIDEO.maxHeight},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const fps = `fps=fps='min(${X_VIDEO.maxFps},source_fps)'`;
  return [
    '-hide_banner', '-nostdin', '-y',
    ...(stretch ? [...ONLY_VIDEO, '-ss', String(stretch.startS)] : []),
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', `${scale},${fps},setsar=1`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-t', String(stretch ? Math.min(stretch.endS - stretch.startS, X_VIDEO.maxSeconds) : X_VIDEO.maxSeconds),
    '-movflags', '+faststart',
    '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    output,
  ];
}

/** ffprobe arguments that describe the file as JSON. */
export function probeArgs(input: string, own = false): string[] {
  return ['-v', 'error', ...(own ? ONLY_VIDEO : []), '-print_format', 'json', '-show_format', '-show_streams', input];
}

/** ffprobe arguments that print the time of every frame of an own file: for one that does not say how long it is. */
export function lastFrameArgs(input: string): string[] {
  return ['-v', 'error', ...ONLY_VIDEO, '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', input];
}

/** ffmpeg arguments that look for a frozen picture and for silence; the findings go to stderr. */
export function analyzeArgs(input: string): string[] {
  return ['-hide_banner', '-nostdin', '-i', input, '-vf', 'freezedetect=n=0.003:d=1.5', '-af', 'silencedetect=n=-45dB:d=1.5', '-f', 'null', '-'];
}

export interface Probe {
  durationS: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Tags left in the container, e.g. title or comment. Empty for a clean file. */
  tags: string[];
}

export function parseProbe(json: unknown): Probe | null {
  if (typeof json !== 'object' || json === null) return null;
  const root = json as { format?: { duration?: unknown; tags?: Record<string, unknown> }; streams?: unknown };
  const streams = Array.isArray(root.streams) ? (root.streams as Record<string, unknown>[]) : [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(root.format?.duration);
  if (!Number.isFinite(duration)) return null;
  // Technical marks every MP4 has are not "metadata" in the sense that matters here.
  const technical = new Set(['major_brand', 'minor_version', 'compatible_brands', 'encoder']);
  const tags = Object.keys(root.format?.tags ?? {}).filter((k) => !technical.has(k.toLowerCase()));
  return {
    durationS: duration,
    width: Number(video?.width) || 0,
    height: Number(video?.height) || 0,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    tags,
  };
}

/** Adds up "start ... end" stretches from a detector's log; a stretch still open at the end runs to the end of the file. */
function stretches(log: string, startKey: string, endKey: string, totalS: number): number {
  const re = new RegExp(`(${startKey}|${endKey}):\\s*(-?[0-9.]+)`, 'g');
  let sum = 0;
  let open: number | null = null;
  for (const m of log.matchAll(re)) {
    const value = Number(m[2]);
    if (!Number.isFinite(value)) continue;
    if (m[1] === startKey) open = Math.max(0, value);
    else if (open !== null) {
      sum += Math.max(0, value - open);
      open = null;
    }
  }
  if (open !== null) sum += Math.max(0, totalS - open);
  return Math.min(sum, totalS);
}

/** Seconds of frozen picture and of silence found by analyzeArgs. */
export function parseAnalysis(stderr: string, totalS: number): { frozenS: number; silentS: number } {
  return {
    frozenS: stretches(stderr, 'freeze_start', 'freeze_end', totalS),
    silentS: stretches(stderr, 'silence_start', 'silence_end', totalS),
  };
}

export interface ClipFileVerdict {
  ok: boolean;
  /** Why the file is not usable. */
  reason: string | null;
  /** A remark for the operator about a usable file. */
  note: string | null;
}

/**
 * Is the cut file fit for a post: moving picture, sound, sane size.
 * A photo with a voice over it shows up as a picture frozen almost all the time.
 */
export function clipFileVerdict(probe: Probe | null, analysis: { frozenS: number; silentS: number }, bytes: number): ClipFileVerdict {
  const no = (reason: string): ClipFileVerdict => ({ ok: false, reason, note: null });
  if (!probe || !probe.hasVideo || probe.durationS <= 0) return no('В файле нет видео.');
  if (!probe.hasAudio) return no('В ролике нет звука.');
  if (probe.durationS < 5) return no('Отрезок короче пяти секунд.');
  if (probe.height < X_VIDEO.minHeight) return no(`Низкое качество картинки: ${probe.height}p.`);
  if (analysis.frozenS / probe.durationS >= 0.8) return no('Картинка почти не меняется: это фото или заставка со звуком, не живая съёмка.');
  if (analysis.silentS / probe.durationS >= 0.8) return no('Почти весь отрезок без звука.');
  if (bytes > X_VIDEO.maxBytes) return no('Файл больше 512 МБ, X его не примет.');

  const notes: string[] = [];
  if (analysis.frozenS / probe.durationS >= 0.4) notes.push(`картинка стоит на месте ${Math.round((analysis.frozenS / probe.durationS) * 100)}% времени`);
  if (probe.height < 720 && probe.width < 1280) notes.push(`качество ${probe.height}p`);
  return { ok: true, reason: null, note: notes.length > 0 ? notes.join('; ') : null };
}
