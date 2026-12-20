/**
 * Dressing a ready clip for a post: an upright frame, the channel's logo, plain colour correction.
 * Every setting is chosen by the operator and gives the same picture each time it is applied;
 * nothing here is random and nothing is meant to hide where the clip came from.
 */

export const LOGO_PLACES = ['none', 'tl', 'tr', 'bl', 'br'] as const;
export type LogoPlace = (typeof LOGO_PLACES)[number];

export interface ClipStyle {
  /** source = the frame as it is, vertical = 9:16. */
  frame: 'source' | 'vertical';
  /** Which part of a wide frame the upright one takes: 0 = the left edge, 50 = the middle, 100 = the right edge. */
  shift: number;
  /** The upright frame is placed by the face when the clip is made; "shift" then gets the place that was found. */
  byFace?: boolean;
  /** The corner the logo stands in. */
  logo: LogoPlace;
  /** Width of the logo, per cent of the frame's width. */
  logoSize: number;
  /** -50..50, 0 = untouched. */
  brightness: number;
  contrast: number;
  saturation: number;
}

export const PLAIN_STYLE: ClipStyle = { frame: 'source', shift: 50, logo: 'none', logoSize: 18, brightness: 0, contrast: 0, saturation: 0 };

export const LOGO_SIZE = { min: 8, max: 40 } as const;
export const COLOUR_LIMIT = 50;
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** Upright video for X and the other short-video feeds. */
export const VERTICAL = { width: 720, height: 1280 } as const;

/** Reads settings that came from outside. Null when anything in them is off. */
export function parseClipStyle(raw: unknown): ClipStyle | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  if (r.frame !== 'source' && r.frame !== 'vertical') return null;
  if (r.byFace !== undefined && typeof r.byFace !== 'boolean') return null;
  if (!LOGO_PLACES.includes(r.logo as LogoPlace)) return null;
  if (!within(r.shift, 0, 100) || !within(r.logoSize, LOGO_SIZE.min, LOGO_SIZE.max)) return null;
  const { brightness, contrast, saturation } = r;
  if (!within(brightness, -COLOUR_LIMIT, COLOUR_LIMIT) || !within(contrast, -COLOUR_LIMIT, COLOUR_LIMIT) || !within(saturation, -COLOUR_LIMIT, COLOUR_LIMIT)) return null;
  return { frame: r.frame, shift: r.shift, logo: r.logo as LogoPlace, logoSize: r.logoSize, brightness, contrast, saturation, ...(r.byFace === true ? { byFace: true } : {}) };
}

/** Nothing to do: the clean cut is what the operator wants. */
export const isPlain = (s: ClipStyle) => s.frame === 'source' && s.logo === 'none' && s.brightness === 0 && s.contrast === 0 && s.saturation === 0;

/** The filters, from input 0 (the clip) and, when a logo is wanted, input 1 (the picture), to [v]. */
export function styleFilter(s: ClipStyle, source: { width: number; height: number }): string {
  const out = s.frame === 'vertical' ? VERTICAL : source;
  const steps: string[] = [];
  if (s.frame === 'vertical') {
    steps.push(`crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)':x='(iw-ow)*${s.shift / 100}':y='(ih-oh)/2'`, `scale=${out.width}:${out.height}:flags=lanczos`);
  }
  if (s.brightness !== 0 || s.contrast !== 0 || s.saturation !== 0) {
    steps.push(`eq=brightness=${s.brightness / 200}:contrast=${1 + s.contrast / 100}:saturation=${1 + s.saturation / 50}`);
  }
  steps.push('setsar=1');
  const picture = `[0:v:0]${steps.join(',')}`;
  if (s.logo === 'none') return `${picture},format=yuv420p[v]`;

  // The colours of the logo stay as they are: it is laid on after the correction.
  const margin = Math.round(Math.min(out.width, out.height) * 0.04);
  const width = Math.max(2, Math.round((out.width * s.logoSize) / 100));
  const x = s.logo.endsWith('l') ? String(margin) : `W-w-${margin}`;
  const y = s.logo.startsWith('t') ? String(margin) : `H-h-${margin}`;
  return [
    `${picture}[base]`,
    `[1:v:0]format=rgba,scale=w=${width}:h=${Math.round(out.height / 3)}:force_original_aspect_ratio=decrease:flags=lanczos[logo]`,
    `[base][logo]overlay=x=${x}:y=${y}:format=auto,format=yuv420p[v]`,
  ].join(';');
}

interface StyleJob {
  style: ClipStyle;
  input: string;
  /** Size of the input. */
  width: number;
  height: number;
  /** Path of the picture; needed when the style has a logo. */
  logo: string | null;
  output: string;
}

const inputs = (job: StyleJob) => (job.style.logo === 'none' || !job.logo ? ['-i', job.input] : ['-i', job.input, '-i', job.logo]);

/** ffmpeg arguments that make the dressed clip. The sound is passed on untouched. */
export function styleArgs(job: StyleJob): string[] {
  return [
    '-hide_banner', '-nostdin', '-y',
    ...inputs(job),
    '-filter_complex', styleFilter(job.style, job),
    '-map', '[v]', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy',
    '-movflags', '+faststart',
    job.output,
  ];
}

/** ffmpeg arguments for one frame through the same filters: what is shown before the clip is made. */
export function stylePreviewArgs(job: StyleJob, atS: number): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-ss', String(Math.max(0, atS)), ...inputs(job), '-filter_complex', styleFilter(job.style, job), '-map', '[v]', '-frames:v', '1', '-q:v', '4', '-update', '1', job.output];
}

/** The kind of a picture by its first bytes; the name and the declared type are not trusted. */
export function pictureKind(head: Uint8Array): 'png' | 'jpg' | 'webp' | null {
  const at = (from: number, text: string) => [...text].every((ch, i) => head[from + i] === ch.charCodeAt(0));
  if (head[0] === 0x89 && at(1, 'PNG')) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  return null;
}
