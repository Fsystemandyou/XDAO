/**
 * Face Scan: the hook of the tab "Видео" with real faces in it. A face detector (YuNet, from OpenCV) looks at the first
 * seconds frame by frame on the server; the faces it finds become the targets of the hook, and their eyes, nose and
 * mouth corners the points of the mesh drawn over them. No model that costs a subscription is asked.
 * Only the reading of the detector and the plan live here; running it is the server's job.
 */
import { HOOK_SECONDS, LEVELS_PER_S, type HookPoint, type HookTarget, type HookText } from './videohook';

/** The detector takes a square of this side; a frame is fitted into its upper left corner. */
export const FACE_INPUT = 640;
/** Frames a second the detector looks at. */
export const FACE_FPS = 10;
const SCORE_MIN = 0.6;
const OVERLAP_MAX = 0.3;
const STRIDES = [8, 16, 32] as const;

/** A face in the detector's square, in its pixels: the box, how sure it is, and five points (eyes, nose, mouth corners) as x, y pairs. */
export interface Face { x: number; y: number; w: number; h: number; score: number; marks: number[] }

/** ffmpeg arguments for the frames of the stretch as raw BGR squares on stdout. */
export function faceFramesArgs(input: string, startS: number, seconds: number): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mpegts,flv',
    '-ss', String(startS), '-t', String(seconds), '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `fps=${FACE_FPS},scale=${FACE_INPUT}:${FACE_INPUT}:force_original_aspect_ratio=decrease,pad=${FACE_INPUT}:${FACE_INPUT}:0:0:black`,
    '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1',
  ];
}

/** Bytes of one frame on that stdout. */
export const FACE_FRAME_BYTES = FACE_INPUT * FACE_INPUT * 3;

/** The part of the square the picture takes, in pixels. */
export function faceContent(source: { width: number; height: number }): { w: number; h: number } {
  const k = FACE_INPUT / Math.max(source.width, source.height);
  return { w: source.width * k, h: source.height * k };
}

/** One BGR frame as the detector's input: planes of blue, green and red, values 0..255. */
export function faceTensor(bgr: Uint8Array): Float32Array {
  const n = FACE_INPUT * FACE_INPUT;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = bgr[i * 3]!;
    out[n + i] = bgr[i * 3 + 1]!;
    out[2 * n + i] = bgr[i * 3 + 2]!;
  }
  return out;
}

const overlap = (a: Face, b: Face): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
};

/** The detector's outputs (cls_8, obj_8, bbox_8, kps_8, … for strides 8, 16, 32) as faces, the doubtful and the repeated left out. */
export function readFaces(out: Record<string, ArrayLike<number>>, size = FACE_INPUT): Face[] {
  const found: Face[] = [];
  for (const s of STRIDES) {
    const [cls, obj, box, kps] = [out[`cls_${s}`], out[`obj_${s}`], out[`bbox_${s}`], out[`kps_${s}`]];
    if (!cls || !obj || !box || !kps) continue;
    const cols = Math.floor(size / s);
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!)));
      if (score < SCORE_MIN) continue;
      const [c, r] = [i % cols, Math.floor(i / cols)];
      const cx = (c + box[i * 4]!) * s;
      const cy = (r + box[i * 4 + 1]!) * s;
      const w = Math.exp(box[i * 4 + 2]!) * s;
      const h = Math.exp(box[i * 4 + 3]!) * s;
      const marks = Array.from({ length: 10 }, (_, k) => ((k % 2 === 0 ? c : r) + kps[i * 10 + k]!) * s);
      found.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, marks });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept: Face[] = [];
  for (const f of found) if (kept.every((k) => overlap(k, f) <= OVERLAP_MAX)) kept.push(f);
  return kept;
}

/** Faces smaller than this share of the picture's height are too far to scan. */
const FACE_MIN = 0.06;
/** The main face and at most this many others; over a long stretch they are whoever is in sight at the time. */
const OTHERS_MAX = 5;
/** A face lost for longer than this starts a new track. */
const GAP_S = 0.6;

interface Track { points: (HookPoint & { score: number })[] }

/**
 * The faces of every frame linked into the people they belong to. The main one is the face seen longest and largest;
 * faces glimpsed for a moment are left out. `frames`: seconds from the start of the stretch and the faces in the square.
 */
export function faceTargets(frames: { t: number; faces: Face[] }[], source: { width: number; height: number }): { targets: HookTarget[]; score: number } {
  const area = faceContent(source);
  const tracks: Track[] = [];
  for (const { t, faces } of frames) {
    const taken = new Set<Track>();
    for (const f of faces) {
      const p = { t, x: f.x / area.w, y: f.y / area.h, w: f.w / area.w, h: f.h / area.h, fx: (f.x + f.w / 2) / area.w, fy: (f.y + f.h / 2) / area.h, m: f.marks.map((v, k) => v / (k % 2 === 0 ? area.w : area.h)), score: f.score };
      if (p.h < FACE_MIN || p.x + p.w / 2 > 1 || p.y + p.h / 2 > 1) continue;
      // The nearest track still open, if this face could be the same person a moment later.
      let best: Track | null = null;
      let near = Infinity;
      for (const tr of tracks) {
        const last = tr.points.at(-1)!;
        const d = Math.hypot(last.fx! - p.fx, last.fy! - p.fy);
        if (taken.has(tr) || t - last.t > GAP_S || d > Math.max(last.w, p.w) * 1.2 || d >= near) continue;
        best = tr;
        near = d;
      }
      if (best) best.points.push(p);
      else tracks.push((best = { points: [p] }));
      taken.add(best);
    }
  }
  const worth = (points: Track['points']) => points.reduce((s, p) => s + p.w * p.h, 0);
  // A face seen for a quarter of a short stretch, or for two seconds of a long one.
  const enough = Math.max(3, Math.min(Math.max(1, frames.length) * 0.25, 2 * FACE_FPS));
  const kept = tracks.filter((tr) => tr.points.length >= enough);
  // The main one: at every moment the largest face in sight, kept until it is gone or another is much larger.
  const main: Track['points'] = [];
  const used = new Set<object>();
  let current: Track | null = null;
  for (const { t } of frames) {
    const here = kept.map((tr) => ({ tr, p: tr.points.find((q) => q.t === t) })).filter((x): x is { tr: Track; p: Track['points'][number] } => x.p !== undefined);
    if (here.length === 0) continue;
    const largest = here.reduce((a, b) => (b.p.w * b.p.h > a.p.w * a.p.h ? b : a));
    const mine = here.find((x) => x.tr === current);
    const pick = mine && largest.p.w * largest.p.h < mine.p.w * mine.p.h * 1.6 ? mine : largest;
    current = pick.tr;
    main.push(pick.p);
    used.add(pick.p);
  }
  const others = kept
    .map((tr) => tr.points.filter((p) => !used.has(p)))
    .filter((points) => points.length >= enough)
    .sort((a, b) => worth(b) - worth(a))
    .slice(0, OTHERS_MAX);
  const strip = (points: Track['points']) => smooth(points).map(({ score: _s, ...p }) => p);
  return {
    targets: main.length === 0 ? [] : [{ label: 'FACE 01', main: true, path: strip(main) }, ...others.map((points, i) => ({ label: `FACE 0${i + 2}`, main: false, path: strip(points) }))],
    score: main.length ? main.reduce((a, p) => a + p.score, 0) / main.length : 0,
  };
}

/** Each point the mean of itself and its neighbours: a detector's box trembles from frame to frame. */
function smooth<P extends HookPoint>(points: P[]): P[] {
  const keys = ['x', 'y', 'w', 'h', 'fx', 'fy'] as const;
  return points.map((p, i) => {
    const near = points.slice(Math.max(0, i - 1), i + 2).filter((q) => Math.abs(q.t - p.t) < GAP_S);
    const mean = (get: (q: P) => number) => near.reduce((s, q) => s + get(q), 0) / near.length;
    const out = { ...p };
    for (const k of keys) (out as Record<string, unknown>)[k] = mean((q) => q[k] ?? 0);
    if (p.m) out.m = p.m.map((_, n) => mean((q) => q.m?.[n] ?? p.m![n]!));
    return out;
  });
}

/** The words of a Face Scan: only what was really measured. The operator may change every one. */
export function faceHookText(seconds: number, found: { faces: number; score: number; levels: number[] }): HookText {
  const loud = found.levels.slice(0, Math.round(seconds * LEVELS_PER_S)).filter((v) => v > 25).length / Math.max(1, Math.round(seconds * LEVELS_PER_S));
  return {
    mode: 'tracker',
    seconds: Math.min(HOOK_SECONDS.max, Math.max(HOOK_SECONDS.min, Math.round(seconds))),
    tone: 'cyan',
    title: 'FACE SCAN',
    badge: 'FACE MESH',
    status: found.faces > 1 ? `FACES IN FRAME: ${found.faces} · TRACKING` : 'FACE DETECTED · TRACKING',
    tags: ['FACE ID', 'LIVE'],
    rows: [
      { key: 'FACES', value: String(found.faces) },
      { key: 'CONFIDENCE', value: `${Math.round(found.score * 100)}%` },
      { key: 'POINTS', value: 'EYES · NOSE · MOUTH' },
      { key: 'VOICE', value: found.levels.length === 0 ? 'NO SOUND' : loud > 0.3 ? 'SPEAKING' : 'QUIET' },
    ],
    words: '',
  };
}
