/**
 * The tab "Видео": ordinary editing of a video by the operator's settings.
 * The same settings always give the same picture: nothing here is random and nothing is meant to keep X
 * from recognising a repeat. Only command lines and parsing live here; running the tools is the server's job.
 */
import { LOGO_PLACES, LOGO_SIZE, type LogoPlace } from './clipstyle';
import { X_VIDEO } from './clipfile';
import { hookFilter, parseHookText, type HookText, type HookTrack } from './videohook';
import { parseClock } from './watch';
import type { Segment } from './youtube';

export interface VideoEdit {
  /** The stretch of the source, seconds; endS null = to the end. */
  startS: number;
  endS: number | null;
  /** Per cent of the ordinary speed. */
  speed: number;
  frame: 'source' | 'vertical' | 'square';
  /** A narrower frame either cuts the picture or holds all of it over its own blurred copy. */
  fit: 'crop' | 'blur';
  /** Which part of the picture a narrower frame takes: 0 = left or top, 50 = the middle, 100 = right or bottom. */
  shift: number;
  /** Per cent the picture is brought closer. */
  zoom: number;
  mirror: boolean;
  /** -50..50, 0 = untouched. */
  brightness: number;
  contrast: number;
  saturation: number;
  /** -50 cold .. 50 warm. */
  warmth: number;
  /** Turn of the colours round the wheel, degrees; 0 = untouched. */
  hue: number;
  /** The picture leaned, degrees; the corners are cut off with it. */
  tilt: number;
  /** 0..100, 0 = none. */
  sharpness: number;
  grain: number;
  vignette: number;
  logo: LogoPlace;
  logoSize: number;
  title: string;
  titlePlace: 'top' | 'bottom';
  /** Seconds the title stays; 0 = to the end. */
  titleS: number;
  subtitles: boolean;
  /** Per cent of the source's own sound, 0 = silent. */
  volume: number;
  /** The voice higher or lower, semitones; the tempo stays. */
  pitch: number;
  /** Seconds the picture and the sound go out at the end. */
  fadeS: number;
  /** The first seconds dressed as a reading device; null = none. */
  hook: HookText | null;
}

/** What a preset keeps: the look. The stretch, the title and the hook belong to one video. */
export type EditLook = Omit<VideoEdit, 'startS' | 'endS' | 'title' | 'hook'>;

export const PLAIN_EDIT: VideoEdit = {
  startS: 0, endS: null, speed: 100, frame: 'source', fit: 'crop', shift: 50, zoom: 0, mirror: false,
  brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, tilt: 0, sharpness: 0, grain: 0, vignette: 0,
  logo: 'none', logoSize: 18, title: '', titlePlace: 'top', titleS: 0, subtitles: false, volume: 100, pitch: 0, fadeS: 0, hook: null,
};
/** Settings kept before these were there are read as if they were untouched. */
const LATER = { fit: PLAIN_EDIT.fit, warmth: PLAIN_EDIT.warmth, titleS: PLAIN_EDIT.titleS, volume: PLAIN_EDIT.volume, fadeS: PLAIN_EDIT.fadeS, hue: 0, tilt: 0, pitch: 0 };

export const EDIT_LIMITS = { speed: [50, 200], zoom: [0, 40], colour: [-50, 50], amount: [0, 100], volume: [0, 200], fadeS: [0, 3], titleS: [0, 10], hue: [-30, 30], tilt: [-5, 5], pitch: [-4, 4] } as const;
export const TITLE_MAX = 120;
export const PRESET_NAME_MAX = 40;
/** The longest source and result, seconds. */
export const SOURCE_MAX_S = 2 * 3600;
export const RESULT_MAX_S = 10 * 60;

/** Mirroring stands in none of them: it turns every caption in the picture back to front. */
export const VIDEO_PRESETS: { name: string; look: Partial<EditLook> }[] = [
  { name: 'Лёгкий', look: { contrast: 5, saturation: 6, sharpness: 20 } },
  { name: 'Средний', look: { zoom: 5, contrast: 10, saturation: 12, sharpness: 35, vignette: 25 } },
  { name: 'Сильный', look: { zoom: 12, brightness: 3, contrast: 18, saturation: 20, sharpness: 50, grain: 25, vignette: 45 } },
];

/** A ready preset sets the picture and leaves alone what is chosen apart from it: the frame, the logo, the speed, the subtitles. */
export function withPreset(edit: VideoEdit, look: Partial<EditLook>): VideoEdit {
  const { zoom, brightness, contrast, saturation, warmth, hue, tilt, sharpness, grain, vignette, mirror } = PLAIN_EDIT;
  return { ...edit, zoom, brightness, contrast, saturation, warmth, hue, tilt, sharpness, grain, vignette, mirror, ...look };
}

export function lookOf(edit: VideoEdit): EditLook {
  const { startS: _start, endS: _end, title: _title, hook: _hook, ...look } = edit;
  return look;
}

/** Reads settings that came from outside. Null when anything in them is off. */
export function parseVideoEdit(raw: unknown): VideoEdit | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r: Record<string, unknown> = { ...LATER, ...raw };
  const whole = (v: unknown, [min, max]: readonly [number, number]): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  const second = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= SOURCE_MAX_S;
  const { startS, endS, speed, frame, shift, zoom, mirror, brightness, contrast, saturation, sharpness, grain, vignette, logo, logoSize, title, titlePlace, subtitles, fit, warmth, titleS, volume, fadeS, hue, tilt, pitch } = r;
  if (!second(startS) || !(endS === null || (second(endS) && endS > startS))) return null;
  if (!whole(speed, EDIT_LIMITS.speed) || !whole(shift, EDIT_LIMITS.amount) || !whole(zoom, EDIT_LIMITS.zoom)) return null;
  if (frame !== 'source' && frame !== 'vertical' && frame !== 'square') return null;
  if ((fit !== 'crop' && fit !== 'blur') || !whole(warmth, EDIT_LIMITS.colour) || !whole(titleS, EDIT_LIMITS.titleS) || !whole(volume, EDIT_LIMITS.volume) || !whole(fadeS, EDIT_LIMITS.fadeS)) return null;
  if (!whole(hue, EDIT_LIMITS.hue) || !whole(tilt, EDIT_LIMITS.tilt) || !whole(pitch, EDIT_LIMITS.pitch)) return null;
  if (typeof mirror !== 'boolean' || typeof subtitles !== 'boolean') return null;
  if (!whole(brightness, EDIT_LIMITS.colour) || !whole(contrast, EDIT_LIMITS.colour) || !whole(saturation, EDIT_LIMITS.colour)) return null;
  if (!whole(sharpness, EDIT_LIMITS.amount) || !whole(grain, EDIT_LIMITS.amount) || !whole(vignette, EDIT_LIMITS.amount)) return null;
  if (!LOGO_PLACES.includes(logo as LogoPlace) || !whole(logoSize, [LOGO_SIZE.min, LOGO_SIZE.max])) return null;
  if (typeof title !== 'string' || title.length > TITLE_MAX || (titlePlace !== 'top' && titlePlace !== 'bottom')) return null;
  const hook = r.hook === null || r.hook === undefined ? null : parseHookText(r.hook);
  if (r.hook && !hook) return null;
  return { startS, endS, speed, frame, fit, shift, zoom, mirror, brightness, contrast, saturation, warmth, hue, tilt, sharpness, grain, vignette, logo: logo as LogoPlace, logoSize, title, titlePlace, titleS, subtitles, volume, pitch, fadeS, hook };
}

/** A time typed by hand: "1:15", "1:02:03.5" or plain seconds. */
export function parseTyped(text: string): number | null {
  return /^\s*\d+(?:[.,]\d+)?\s*$/.test(text) ? Number(text.replace(',', '.')) : parseClock(text.replace(',', '.'));
}

/** "0:15-1:20" typed beside a link; "0:15" alone means from there to the end. Null when it is not a stretch. */
export function parseStretch(text: string): Pick<VideoEdit, 'startS' | 'endS'> | null {
  const parts = text.trim().split(/\s*[-–—]\s*/);
  if (parts.length > 2) return null;
  const startS = parseTyped(parts[0]!);
  const endS = parts.length === 2 ? parseTyped(parts[1]!) : null;
  if (startS === null || startS > SOURCE_MAX_S || (parts.length === 2 && (endS === null || endS <= startS || endS > SOURCE_MAX_S))) return null;
  return { startS, endS };
}

/** A saved preset as it lies in the database. */
export function parseEditLook(raw: unknown): EditLook | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const edit = parseVideoEdit({ ...raw, startS: 0, endS: null, title: '', hook: null });
  return edit && lookOf(edit);
}

/** Seconds of the source that are taken, and how long they last in the result. */
export function editLength(edit: VideoEdit, sourceS: number): { takenS: number; resultS: number } {
  const takenS = Math.max(0, Math.min(edit.endS ?? sourceS, sourceS) - edit.startS);
  return { takenS, resultS: (takenS * 100) / edit.speed };
}

/** Why these settings do not fit this video; null when they do. */
export function editProblem(edit: VideoEdit, sourceS: number): string | null {
  const { resultS } = editLength(edit, sourceS);
  if (edit.startS >= sourceS) return 'Начало отрезка дальше конца ролика.';
  if (resultS < 1) return 'Отрезок короче секунды.';
  if (edit.hook && blurred(edit)) return 'ИИ-хук не ставится на кадр с размытым фоном. Выберите «обрезать» или уберите хук.';
  if (resultS > RESULT_MAX_S) return `Ролик выйдет длиннее ${RESULT_MAX_S / 60} минут. Отметьте отрезок покороче.`;
  return null;
}

/** The whole picture lies over its blurred copy; with the source's own frame there is nothing to fill. */
const blurred = (edit: VideoEdit) => edit.fit === 'blur' && edit.frame !== 'source';

interface Size { width: number; height: number }

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const LONG_SIDE = 1920;
/** A narrow frame cut from a small picture is brought up to this width, a large one keeps its own sharpness up to the second. */
const SHORT_SIDE = { min: 720, max: 1080 };

/** Size of the result. Upright sources keep their sharpness: they are not squeezed into a lying frame. */
export function editSize(edit: VideoEdit, source: Size): Size {
  if (edit.frame === 'source') {
    const k = Math.min(1, LONG_SIDE / Math.max(source.width, source.height));
    return { width: even(source.width * k), height: even(source.height * k) };
  }
  const ratio = edit.frame === 'square' ? 1 : 9 / 16;
  const natural = blurred(edit) ? Math.max(source.width, source.height * ratio) : Math.min(source.width, source.height * ratio) / (1 + edit.zoom / 100);
  const width = even(Math.min(SHORT_SIDE.max, Math.max(SHORT_SIDE.min, natural)));
  return { width, height: even(width / ratio) };
}

/** A path inside a filter: Windows' backslashes and the colon after the drive are signs of their own there. */
const filterPath = (path: string) => `'${path.replace(/\\/g, '/').replace(/:/g, '\\:')}'`;

export interface EditJob {
  edit: VideoEdit;
  input: string;
  /** Size of the picture as it is shown, after the turn written in the file. */
  source: Size;
  hasAudio: boolean;
  /** How long the result is, seconds: the end goes out by it. */
  resultS: number;
  /** Path of the logo's picture. */
  logo: string | null;
  /** Path of the .ass file with the title and the subtitles; null when there is nothing to write. */
  captions: string | null;
  /** What the hook follows, and the path of the .ass file with its drawing; null without a hook. */
  hook: { track: HookTrack; drawing: string } | null;
}

/** When the end starts to go out; null when it does not. A short video goes out over half of it at most. */
function fadeOf({ edit, resultS }: EditJob): { fromS: string; s: string } | null {
  const s = Math.min(edit.fadeS, resultS / 2);
  return s > 0 ? { fromS: (resultS - s).toFixed(3), s: s.toFixed(3) } : null;
}

/** What is done to the sound, in order. */
function soundFilters(job: EditJob): string[] {
  const { edit } = job;
  const fade = fadeOf(job);
  // The voice is moved before the tempo: the pitch is that of the source, not of the faster sound.
  return [...(edit.pitch === 0 ? [] : [`rubberband=pitch=${(2 ** (edit.pitch / 12)).toFixed(5)}`]), ...(edit.speed === 100 ? [] : [`atempo=${edit.speed / 100}`]), ...(edit.volume === 100 ? [] : [`volume=${edit.volume / 100}`, 'alimiter=limit=0.97']), ...(fade ? [`afade=t=out:st=${fade.fromS}:d=${fade.s}`] : [])];
}

/**
 * The filters from input 0 (the video) and, when a logo is wanted, input 1 (the picture), to [v].
 * `stillS`: for one frame, the second of the finished video it stands at.
 */
export function editFilter(job: EditJob, stillS: number | null = null): string {
  const { edit, source } = job;
  const out = editSize(edit, source);
  const steps: string[] = [];
  if (edit.zoom > 0) steps.push(`crop=w=iw/${1 + edit.zoom / 100}:h=ih/${1 + edit.zoom / 100}`);
  if (edit.mirror) steps.push('hflip');
  if (edit.tilt !== 0) {
    // Brought closer just enough that the turned picture covers the whole frame: no black corners.
    const a = (Math.abs(edit.tilt) * Math.PI) / 180;
    const k = (Math.cos(a) + Math.max(source.width / source.height, source.height / source.width) * Math.sin(a)).toFixed(4);
    steps.push(`rotate=${((edit.tilt * Math.PI) / 180).toFixed(5)}:ow=iw:oh=ih:c=black:bilinear=1`, `crop=w=iw/${k}:h=ih/${k}`);
  }
  if (edit.frame !== 'source' && !blurred(edit)) {
    const [w, h] = edit.frame === 'square' ? ['min(iw,ih)', 'min(iw,ih)'] : ['min(iw,ih*9/16)', 'min(ih,iw*16/9)'];
    steps.push(`crop=w='${w}':h='${h}':x='(iw-ow)*${edit.shift / 100}':y='(ih-oh)*${edit.shift / 100}'`);
  }
  if (blurred(edit)) {
    // Blurred small and brought up again: a wide blur of a large picture takes far longer and looks the same.
    const small = { w: even(out.width / 6), h: even(out.height / 6) };
    steps.push(
      `split=2[back][front];[back]scale=${small.w}:${small.h}:force_original_aspect_ratio=increase,crop=${small.w}:${small.h},gblur=sigma=8,eq=brightness=-0.12,scale=${out.width}:${out.height},setsar=1[soft];` +
        `[front]scale=${out.width}:${out.height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[sharp];[soft][sharp]overlay=x=(W-w)/2:y=(H-h)/2`,
      'setsar=1',
    );
  } else steps.push(`scale=${out.width}:${out.height}:flags=lanczos`, 'setsar=1');
  if (stillS !== null) steps.push(`setpts=PTS-STARTPTS+${stillS.toFixed(3)}/TB`);
  else {
    if (edit.speed !== 100) steps.push(`setpts=PTS*100/${edit.speed}`);
    steps.push(`fps=fps='min(${X_VIDEO.maxFps},source_fps)'`);
  }
  if (edit.brightness !== 0 || edit.contrast !== 0 || edit.saturation !== 0) {
    steps.push(`eq=brightness=${edit.brightness / 200}:contrast=${1 + edit.contrast / 100}:saturation=${1 + edit.saturation / 50}`);
  }
  if (edit.warmth !== 0) steps.push(`colorbalance=rm=${edit.warmth / 200}:bm=${-edit.warmth / 200}`);
  if (edit.hue !== 0) steps.push(`hue=h=${edit.hue}`);
  if (edit.sharpness > 0) steps.push(`unsharp=5:5:${(edit.sharpness * 0.015).toFixed(2)}`);
  // The seed is fixed: without it the same settings would give another file every time.
  if (edit.grain > 0) steps.push(`noise=alls=${Math.max(1, Math.round(edit.grain * 0.3))}:allf=t:all_seed=1`);
  if (edit.vignette > 0) steps.push(`vignette=angle=${(edit.vignette * 0.012).toFixed(3)}`);

  // The logo and the words are laid on last: their colours stay as they are.
  const fade = fadeOf(job);
  const last = `${job.captions ? `ass=filename=${filterPath(job.captions)},` : ''}${fade ? `fade=t=out:st=${fade.fromS}:d=${fade.s},` : ''}format=yuv420p[v]`;
  let picture = `[0:v:0]${steps.join(',')}`;
  if (edit.hook && job.hook) {
    const view = { text: edit.hook, track: job.hook.track, look: edit, source, size: out };
    picture = [`${picture},format=yuv420p[plain]`, ...hookFilter(view, 'plain', 'hooked', `ass=filename=${filterPath(job.hook.drawing)}`), '[hooked]null'].join(';');
  }
  if (edit.logo === 'none' || !job.logo) return `${picture},${last}`;
  const margin = Math.round(Math.min(out.width, out.height) * 0.04);
  const x = edit.logo.endsWith('l') ? String(margin) : `W-w-${margin}`;
  const y = edit.logo.startsWith('t') ? String(margin) : `H-h-${margin}`;
  return [
    `${picture}[base]`,
    `[1:v:0]format=rgba,scale=w=${even((out.width * edit.logoSize) / 100)}:h=${Math.round(out.height / 3)}:force_original_aspect_ratio=decrease:flags=lanczos[logo]`,
    `[base][logo]overlay=x=${x}:y=${y}:format=auto${edit.hook && job.hook ? `:enable='gte(t,${edit.hook.seconds})'` : ''},${last}`,
  ].join(';');
}

/** A file from outside may only be a video itself, not a playlist that leads to other files or addresses. */
const ONLY_VIDEO = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mpegts,flv'];
const logoInput = (job: EditJob) => (job.edit.logo === 'none' || !job.logo ? [] : ['-i', job.logo]);

/** ffmpeg arguments that make the file; how far it has come goes to stdout. */
export function editArgs(job: EditJob, output: string): string[] {
  const { edit } = job;
  const sound = job.hasAudio && edit.volume > 0;
  const filters = soundFilters(job).join(',');
  return [
    '-hide_banner', '-nostdin', '-y', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1',
    ...ONLY_VIDEO, '-ss', String(edit.startS), ...(edit.endS === null ? [] : ['-t', String(Math.round((edit.endS - edit.startS) * 1000) / 1000)]), '-i', job.input,
    ...logoInput(job),
    '-filter_complex', editFilter(job),
    '-map', '[v]', ...(sound ? ['-map', '0:a:0'] : []), '-sn', '-dn',
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-maxrate', '12M', '-bufsize', '24M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads', '8',
    ...(sound ? [...(filters ? ['-af', filters] : []), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2'] : []),
    '-movflags', '+faststart',
    output,
  ];
}

/** ffmpeg arguments for one frame through the same filters. */
export function editPreviewArgs(job: EditJob, atS: number, output: string): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...ONLY_VIDEO, '-ss', String(Math.max(0, atS)), '-i', job.input, ...logoInput(job), '-filter_complex', editFilter(job, Math.max(0, ((atS - job.edit.startS) * 100) / job.edit.speed)), '-map', '[v]', '-frames:v', '1', '-q:v', '4', '-update', '1', output];
}

/** ffmpeg arguments for the sound of the stretch alone: what the subtitles are heard from. */
export function editSoundArgs(input: string, edit: Pick<VideoEdit, 'startS'>, takenS: number, output: string): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...ONLY_VIDEO, '-ss', String(edit.startS), '-t', String(takenS), '-i', input, '-vn', '-sn', '-dn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', output];
}

/** Seconds of the result that are ready, from ffmpeg's "-progress"; null while it has not said. */
export function progressSeconds(text: string): number | null {
  const all = [...text.matchAll(/^out_time_us=(\d+)\s*$/gm)];
  return all.length > 0 ? Number(all.at(-1)![1]) / 1_000_000 : null;
}

/** Size of the picture as a player shows it: a phone films lying down and writes the turn beside. */
export function shownSize(json: unknown): Size | null {
  const streams = (json as { streams?: unknown } | null)?.streams;
  const video = (Array.isArray(streams) ? (streams as Record<string, unknown>[]) : []).find((s) => s.codec_type === 'video');
  const width = Number(video?.width) || 0;
  const height = Number(video?.height) || 0;
  if (width <= 0 || height <= 0) return null;
  const side = (Array.isArray(video!.side_data_list) ? (video!.side_data_list as Record<string, unknown>[]) : []).find((d) => d.rotation !== undefined);
  const turned = Math.abs(Number(side?.rotation ?? 0)) % 180 === 90;
  return turned ? { width: height, height: width } : { width, height };
}

/* ---------- words over the picture ---------- */

export interface Caption { startS: number; endS: number; text: string }

const LINE_MAX_S = 3;
const PAUSE_S = 0.7;

/** Short lines a viewer reads at a glance: broken at a pause, at the end of a sentence and when they grow long. */
export function captionLines(segments: Segment[], maxChars: number): Caption[] {
  const words = segments.flatMap((s) => {
    if (s.words?.length) return s.words.map((w, i, all) => ({ startS: w.at, endS: w.to ?? all[i + 1]?.at ?? s.endS, text: w.text }));
    // No times of words: they are spread evenly over the phrase.
    const all = s.text.split(/\s+/).filter(Boolean);
    const each = (s.endS - s.startS) / Math.max(1, all.length);
    return all.map((text, i) => ({ startS: s.startS + each * i, endS: s.startS + each * (i + 1), text }));
  });
  const lines: Caption[] = [];
  let open = false;
  for (const w of words) {
    const line = lines.at(-1);
    if (open && line && w.startS - line.endS < PAUSE_S && line.text.length + 1 + w.text.length <= maxChars && w.endS - line.startS <= LINE_MAX_S) {
      line.text += ` ${w.text}`;
      line.endS = Math.max(line.endS, w.endS);
    } else lines.push({ ...w });
    open = !/[.!?…]["»”]?$/.test(w.text);
  }
  // A word said quickly still has to be read, but two lines never stand together.
  return lines.map((l, i) => ({ ...l, endS: Math.min(Math.max(l.endS, l.startS + 0.6), lines[i + 1]?.startS ?? Infinity) })).filter((l) => l.endS > l.startS);
}

/** Characters of one line of subtitles for a frame of this shape. */
export const captionWidth = (size: Size) => (size.width > size.height ? 42 : 24);

const assTime = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360_000)}:${two(Math.floor(cs / 6000) % 60)}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`;
};
/** Braces and backslashes are commands in this format; a text has neither. */
const assText = (text: string) => text.replace(/\\/g, '/').replace(/\{/g, '(').replace(/\}/g, ')').split(/\r?\n/).map((l) => l.trim()).join('\\N');

/** The title and the subtitles as an .ass file. Null when there is nothing to write. */
export function captionsFile(edit: VideoEdit, size: Size, resultS: number, captions: Caption[]): string | null {
  const title = edit.title.trim();
  // The hook has words of its own in the same places: these come after it.
  const fromS = edit.hook?.seconds ?? 0;
  if (!title && captions.length === 0) return null;
  const unit = Math.min(size.width, size.height);
  const side = Math.round(size.width * 0.06);
  const upright = size.height > size.width;
  const style = (name: string, font: number, box: boolean, align: number, margin: number) =>
    `Style: ${name},Arial,${Math.round(unit * font)},&H00FFFFFF,&H00FFFFFF,${box ? '&H00000000' : '&H00101010'},&H80000000,-1,0,0,0,100,100,0,0,${box ? 3 : 1},${Math.round(unit * (box ? 0.012 : 0.005))},0,${align},${side},${side},${Math.round(size.height * margin)},1`;
  // Words at the bottom stand over the buttons that phones draw there.
  const low = upright ? 0.16 : 0.07;
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${size.width}`, `PlayResY: ${size.height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('Title', 0.06, true, edit.titlePlace === 'top' ? 8 : 2, edit.titlePlace === 'top' ? 0.07 : low),
    // With the title at the bottom the subtitles stand above it.
    style('Words', 0.058, false, 2, title && edit.titlePlace === 'bottom' ? low + 0.17 : low),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...(title ? [`Dialogue: 1,${assTime(fromS)},${assTime(edit.titleS > 0 ? fromS + edit.titleS : resultS + 1)},Title,,0,0,0,,${assText(title)}`] : []),
    ...captions.filter((c) => c.endS > fromS).map((c) => `Dialogue: 0,${assTime(Math.max(fromS, c.startS))},${assTime(c.endS)},Words,,0,0,0,,${assText(c.text)}`),
    '',
  ].join('\n');
}

/** Times of the sound of the stretch, as they are in the result. */
export const atSpeed = (captions: Caption[], speed: number): Caption[] => captions.map((c) => ({ ...c, startS: (c.startS * 100) / speed, endS: (c.endS * 100) / speed }));

/* ---------- what the panel shows ---------- */

/** What is to be taken from YouTube; without an end, to the end of the video. */
export interface YoutubeCut {
  youtubeId: string;
  startS: number;
  endS: number | null;
  /** The highest picture wanted, lines; none = 1080. */
  height?: number;
}

/** Who fetches from YouTube: nobody yet, the program on the operator's computer (silent now, or working), or the server itself with the cookies of an account. */
export type HelperState = 'none' | 'asleep' | 'on' | 'server';

/** One line for that program: the number, the video, from, to. */
export const helperJob = (id: number, cut: YoutubeCut): string => `${id} ${cut.youtubeId} ${cut.startS} ${cut.endS ?? 'inf'}`;

/** A longer video is not taken whole without being told so: it would be downloaded for the sake of a minute. */
export const WHOLE_MAX_S = 30 * 60;

/** yt-dlp for one stretch of a YouTube video: H.264 + AAC in MP4, which every player opens. */
export function youtubeCutArgs(cut: YoutubeCut, url: string, outTemplate: string, ffmpegLocation?: string): string[] {
  const whole = cut.startS === 0 && cut.endS === null;
  const h = cut.height ?? DEFAULT_HEIGHT;
  return [
    '--no-playlist', '--no-progress', '--socket-timeout', '30', '--retries', '3',
    '-f', `bv*[height<=${h}]+ba/b[height<=${h}]/b`, '-S', 'lang,res,proto:m3u8,vcodec:h264,acodec:aac',
    '--match-filters', 'duration<=?7200', '--max-filesize', '2G',
    '--merge-output-format', 'mp4', '--remux-video', 'mp4',
    ...(whole ? [] : ['--download-sections', `*${cut.startS}-${cut.endS ?? 'inf'}`, '--force-keyframes-at-cuts']),
    ...(ffmpegLocation ? ['--ffmpeg-location', ffmpegLocation] : []),
    '-o', outTemplate, '--', url,
  ];
}

export const VIDEO_STEPS = { away: ['Качаю отрезок с YouTube'], link: ['Качаю ролик по ссылке'], split: ['Режу на части'], join: ['Привожу ролики к одному размеру', 'Склеиваю'], scan: ['Ищу людей и лица', 'Рисую BIO-SCAN', 'Склеиваю без перекодирования'], fetch: ['Забираю видео из поста'], hook: ['Слушаю звук', 'Смотрю кадры и строю хук'], make: ['Слушаю речь', 'Собираю ролик'] } as const;

/** What is being done to a video; one thing at a time. */
export type WorkKind = 'away' | 'link' | 'fetch' | 'hook' | 'make' | 'split' | 'join' | 'scan';

/** The picture heights a download can be asked for. */
export const VIDEO_HEIGHTS = [2160, 1440, 1080, 720, 480, 360] as const;
export const DEFAULT_HEIGHT = 1080;

export interface VideoItem {
  id: number;
  name: string;
  sourceUrl: string | null;
  /** The stretch of a YouTube video this one is. */
  cut: YoutubeCut | null;
  /** The video this one was cut from. */
  partOf: number | null;
  createdAt: string;
  /** Null while the video is on its way, and when it did not come. */
  source: { width: number; height: number; durationS: number; hasAudio: boolean } | null;
  work: { kind: WorkKind; running: boolean; step: number; percent: number | null } | null;
  error: string | null;
  /** The last hook thought up: its texts, and the stretch it was made for. */
  hook: { id: string; ask: string; text: HookText; startS: number; watchedS: number } | null;
  /** The settings the last result was asked with. */
  edit: VideoEdit | null;
  result: { name: string; bytes: number; width: number; height: number; durationS: number; madeAt: string } | null;
}

export interface VideosResponse {
  videos: VideoItem[];
  presets: { id: number; name: string; look: EditLook }[];
  logo: string | null;
  helper: HelperState;
  /** The server can hear speech, so subtitles can be made. */
  canHear: boolean;
  /** There is a model that looks at pictures, so a hook can be thought up. */
  canHook: boolean;
  /** The face detector is here, so Face Scan can be made. */
  canFace: boolean;
  /** The BIO-SCAN HUD (Python with OpenCV and both models) is here. */
  canBioScan: boolean;
}
