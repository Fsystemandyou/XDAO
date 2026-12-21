/**
 * BIO-SCAN HUD over chosen seconds of a video. Only the pieces around those seconds are made anew, from a key frame
 * before to a key frame after; everything else is copied from the file as it is, picture and sound.
 * The drawing itself is done by apps/server/hud/biohud.py.
 */
import { partsOf, type Stretch } from './videotools';

/** Ready choices of seconds; any others can be typed. */
export const BIO_PRESETS = ['0:00-0:10', '0:00-0:15', '0:00-0:30'] as const;
export const BIO_RANGES_MAX = 20;
/** Stretches closer than this are scanned as one: the HUD does not go out for a moment. */
const JOIN_GAP_S = 0.5;

/** The seconds asked for, in order, overlapping ones as one; or what is wrong with them, in Russian. */
export function bioRanges(stretches: { startS: number; endS: number | null }[], durationS: number): Stretch[] | string {
  if (stretches.length > BIO_RANGES_MAX) return `Не больше ${BIO_RANGES_MAX} отрезков за раз.`;
  const parts = partsOf(stretches, durationS);
  if (typeof parts === 'string') return parts;
  const sorted = [...parts].sort((a, b) => a.startS - b.startS);
  const out: Stretch[] = [];
  for (const p of sorted) {
    const last = out.at(-1);
    if (last && p.startS <= last.endS + JOIN_GAP_S) last.endS = Math.max(last.endS, p.endS);
    else out.push({ ...p });
  }
  return out;
}

/** "0:00-0:10, 0:45-0:55": the seconds as the operator writes them. */
export function bioRangesText(ranges: Stretch[]): string {
  const at = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return ranges.map((r) => `${at(r.startS)}-${at(Math.ceil(r.endS))}`).join(', ');
}

/**
 * A piece made anew: from a key frame to a key frame, with the seconds of the HUD inside it. `cutS`: the decoding time
 * of its first key frame, where the copy before it must stop (frames are decoded ahead of when they are shown).
 */
export interface BioPiece { fromS: number; toS: number; cutS: number; ranges: Stretch[] }

/** A key frame: when it is shown and when it is decoded. */
export interface KeyFrame { pts: number; dts: number }

/** The pieces to make anew, in order, from the video's key frames (any order). */
export function bioPieces(ranges: Stretch[], keyframes: KeyFrame[], durationS: number): BioPiece[] {
  const keys = keyframes.filter((k) => k.pts >= 0 && k.pts < durationS).sort((a, b) => a.pts - b.pts);
  const pieces: BioPiece[] = [];
  for (const r of ranges) {
    const from = keys.filter((k) => k.pts <= r.startS + 1e-6).at(-1) ?? { pts: 0, dts: 0 };
    const toS = keys.find((k) => k.pts >= r.endS - 1e-6)?.pts ?? durationS;
    const last = pieces.at(-1);
    if (last && from.pts <= last.toS + 1e-6) {
      last.toS = Math.max(last.toS, toS);
      last.ranges.push(r);
    } else pieces.push({ fromS: from.pts, toS, cutS: from.dts, ranges: [r] });
  }
  return pieces;
}

/**
 * The list for ffmpeg's concat: the untouched seconds taken from `copy` (the video alone, copied out of the file)
 * between the pieces made anew. Every cut falls on a key frame, so nothing is encoded twice.
 */
export function bioConcat(pieces: BioPiece[], durationS: number, copy: string, piece: (i: number) => string): string {
  const name = (p: string) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  const lines = ['ffconcat version 1.0'];
  let at = 0;
  pieces.forEach((p, i) => {
    // Its length is told outright: counted from the stop it would come out short by the frames decoded ahead.
    if (p.fromS > at + 0.001) lines.push(name(copy), `inpoint ${at.toFixed(6)}`, `outpoint ${p.cutS.toFixed(6)}`, `duration ${(p.fromS - at).toFixed(6)}`);
    lines.push(name(piece(i)));
    at = p.toS;
  });
  if (durationS > at + 0.001) lines.push(name(copy), `inpoint ${at.toFixed(6)}`);
  return `${lines.join('\n')}\n`;
}

/** What the HUD needs to know of a video, and whether its untouched seconds can be copied as they are. */
export interface BioPlan {
  /** False: the whole video goes through the HUD's encoder once (it is not H.264, turned, or of odd pixels). */
  copy: boolean;
  why: string | null;
  width: number;
  height: number;
  fps: string;
  matrix: 'bt709' | 'bt601';
  range: 'tv' | 'pc';
  /** ffmpeg options that keep the colour tags of the source on the new pieces. */
  tags: string[];
  timescale: string;
  hasAudio: boolean;
  audioKbps: number;
}

const fraction = (v: unknown): number => {
  if (typeof v !== 'string') return NaN;
  const [a, b] = v.split('/').map(Number);
  return b ? a! / b : Number(a);
};

/** From ffprobe's JSON (-show_streams -show_format); null when it has no picture. */
export function bioPlan(json: unknown): BioPlan | null {
  const j = json as { streams?: Record<string, unknown>[]; format?: { format_name?: string } } | null;
  const v = j?.streams?.find((s) => s.codec_type === 'video' && !(s.disposition as { attached_pic?: number } | undefined)?.attached_pic);
  const a = j?.streams?.find((s) => s.codec_type === 'audio');
  if (!v || !Number.isInteger(v.width) || !Number.isInteger(v.height)) return null;
  const rotation = Number(((v.side_data_list as { rotation?: number }[] | undefined) ?? []).find((d) => d.rotation !== undefined)?.rotation ?? (v.tags as { rotate?: string } | undefined)?.rotate ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  const sar = typeof v.sample_aspect_ratio === 'string' ? v.sample_aspect_ratio : '1:1';
  const r = fraction(v.r_frame_rate);
  const avg = fraction(v.avg_frame_rate);
  const fps = Number.isFinite(r) && r > 0 && r <= 120 ? String(v.r_frame_rate) : Number.isFinite(avg) && avg > 0 ? String(v.avg_frame_rate) : '30';
  const why =
    v.codec_name !== 'h264' ? `видео в ${String(v.codec_name)}, не H.264`
    : v.pix_fmt !== 'yuv420p' ? `пиксели ${String(v.pix_fmt)}`
    : rotation % 360 !== 0 ? 'ролик повёрнут метаданными'
    : !['1:1', '0:1', 'N/A'].includes(sar) ? 'неквадратные пиксели'
    : !/mp4|mov/.test(j?.format?.format_name ?? '') ? 'файл не MP4'
    : Math.abs(r - avg) > 0.05 * r ? 'частота кадров плавает'
    : null;
  const tag = (key: string, opt: string): string[] => (typeof v[key] === 'string' && v[key] !== 'unknown' && /^[a-z0-9-]+$/.test(v[key] as string) ? [opt, v[key] as string] : []);
  return {
    copy: why === null,
    why,
    width: turned ? (v.height as number) : (v.width as number),
    height: turned ? (v.width as number) : (v.height as number),
    fps,
    matrix: v.color_space === 'bt709' ? 'bt709' : 'bt601',
    range: v.color_range === 'pc' ? 'pc' : 'tv',
    tags: [...tag('color_space', '-colorspace'), ...tag('color_primaries', '-color_primaries'), ...tag('color_transfer', '-color_trc'), ...(v.color_range === 'pc' ? ['-color_range', 'pc'] : ['-color_range', 'tv'])],
    timescale: typeof v.time_base === 'string' && /^1\/\d+$/.test(v.time_base) ? v.time_base.slice(2) : '',
    hasAudio: a !== undefined,
    audioKbps: Math.max(192, Math.min(320, Math.round(Number(a?.bit_rate ?? 0) / 1000) || 0)),
  };
}

/** ffprobe arguments for the key frames: packets only, nothing is decoded. */
export const keyframeArgs = (input: string): string[] => ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,dts_time,flags', '-of', 'csv=p=0', input];

export function readKeyframes(text: string): KeyFrame[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [p, d, flags] = line.split(',');
    const pts = Number(p);
    const dts = d === 'N/A' || d === undefined || d === '' ? pts : Number(d);
    return flags?.includes('K') && Number.isFinite(pts) && Number.isFinite(dts) ? [{ pts, dts }] : [];
  });
}

const HEAD = ['-hide_banner', '-nostdin', '-y', '-nostats', '-loglevel', 'error'];

/** The picture alone, copied out of the file: what the untouched seconds are taken from. */
export const bioCopyArgs = (input: string, output: string): string[] => [...HEAD, '-i', input, '-map', '0:v:0', '-c', 'copy', '-an', '-sn', '-dn', '-f', 'mp4', output];

/**
 * The finished video: the picture as listed (or one piece), the sound of the source, and the sounds of the scan
 * mixed in under it. Without effects the sound is copied as it is.
 */
export function bioMuxArgs(o: { video: string; list: boolean; source: string; hasAudio: boolean; audioKbps: number; durationS: number; sfx: { path: string; atS: number }[] }, output: string): string[] {
  const args = [...HEAD, '-progress', 'pipe:1', ...(o.list ? ['-f', 'concat', '-safe', '0'] : []), '-i', o.video, '-i', o.source];
  for (const s of o.sfx) args.push('-i', s.path);
  args.push('-map', '0:v:0', '-c:v', 'copy');
  if (o.sfx.length === 0) {
    if (o.hasAudio) args.push('-map', '1:a:0', '-c:a', 'copy');
  } else {
    const stereo = 'aformat=sample_rates=48000:channel_layouts=stereo';
    const parts = o.sfx.map((s, i) => `[${i + 2}:a]${stereo},adelay=delays=${Math.round(s.atS * 1000)}:all=1[s${i}]`);
    const inputs = o.sfx.map((_, i) => `[s${i}]`).join('');
    const mix = o.hasAudio
      ? `[1:a:0]${stereo}[a0];[a0]${inputs}amix=inputs=${o.sfx.length + 1}:duration=first:dropout_transition=0:normalize=0[a]`
      : `${inputs}amix=inputs=${o.sfx.length}:duration=longest:dropout_transition=0:normalize=0,apad[a]`;
    args.push('-filter_complex', [...parts, mix].join(';'), '-map', '[a]', '-c:a', 'aac', '-b:a', `${o.audioKbps}k`, '-t', o.durationS.toFixed(3));
  }
  args.push('-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output);
  return args;
}

/**
 * Made-up profiles for game characters: the card then shows a name, an age, an Instagram handle and a match. Nothing
 * of it is looked up or recognized; it is drawn from these lists, or typed by the operator.
 */
export interface BioPerson { name: string; age: number; ig: string; match: number }

export const BIO_PEOPLE_MAX = 4;

const FIRST = ['RUBY', 'JADE', 'NOVA', 'LUNA', 'IVY', 'MAYA', 'ZOE', 'ARIA', 'SKYE', 'CLEO', 'NINA', 'VERA', 'KAI', 'LEO', 'MILO', 'JAX', 'REID', 'NIKO', 'ROWAN', 'DANTE', 'FELIX', 'HUGO', 'MARCO', 'TESS', 'ELIO', 'SASHA'] as const;
const LAST = ['SINCLAIR', 'VOSS', 'HARLOW', 'MERCER', 'KADE', 'ROURKE', 'VALE', 'ASHBY', 'CROSS', 'DUVALL', 'FROST', 'LANGLEY', 'MORROW', 'QUINLAN', 'RENNER', 'SOLIS', 'THORNE', 'WINTERS', 'BLAKE', 'CARVER', 'DRAKE', 'ELLIS', 'GRAVES', 'HALE'] as const;

/** A small fixed generator: the same seed gives the same people, so the panel can show them before the video is made. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` made-up people with different names. */
export function bioPeople(seed: number, count = BIO_PEOPLE_MAX): BioPerson[] {
  const r = seeded(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(r() * list.length)]!;
  const out: BioPerson[] = [];
  while (out.length < Math.min(count, BIO_PEOPLE_MAX)) {
    const first = pick(FIRST);
    const last = pick(LAST);
    if (out.some((p) => p.name.startsWith(`${first} `) || p.name.endsWith(` ${last}`))) continue;
    const f = first.toLowerCase();
    const l = last.toLowerCase();
    const n = 10 + Math.floor(r() * 89);
    const ig = [`${f}.${l}`, `${f}_${l}`, `${f}${l}${n}`, `${f}.${l[0]}.${n}`, `its${f}${l}`][Math.floor(r() * 5)]!;
    out.push({ name: `${first} ${last}`, age: 19 + Math.floor(r() * 16), ig, match: Math.round((94 + r() * 5.6) * 10) / 10 });
  }
  return out;
}

/** The operator's version of a profile, tidied; or why it cannot be drawn. */
export function bioPerson(p: { name: string; age: number; ig: string; match: number }): BioPerson | string {
  const name = p.name.trim().replace(/\s+/g, ' ').toUpperCase();
  const ig = p.ig.trim().replace(/^@/, '').toLowerCase();
  if (!/^[A-Z][A-Z .'-]{0,21}$/.test(name)) return 'Имя: латиницей, до 22 знаков.';
  if (!Number.isInteger(p.age) || p.age < 1 || p.age > 120) return 'Возраст: целое число от 1 до 120.';
  if (!/^[a-z0-9._]{1,30}$/.test(ig)) return 'Instagram: латиница, цифры, точка и подчёркивание, до 30 знаков.';
  if (!(p.match >= 50 && p.match <= 99.9)) return 'Совпадение: от 50 до 99,9%.';
  return { name, age: p.age, ig, match: Math.round(p.match * 10) / 10 };
}
