/**
 * Where an upright frame should stand in a wide one so that the person stays in it.
 * A few frames of the clip are shown to a model that sees pictures; it says where the face is in each,
 * and the place that keeps the face inside in the most frames is worked out here.
 */
import { extractJson } from './json';

const FRAMES = 9;
const COLUMNS = 3;
const FRAME_WIDTH = 480;

export interface FacePlan {
  /** Seconds of the frames, in the order of the sheet. */
  times: number[];
  stepS: number;
  frameWidth: number;
  frameHeight: number;
}

/** Frames spread evenly over the clip. A short clip gets fewer. */
export function facePlan(clip: { durationS: number; width: number; height: number }): FacePlan {
  const count = Math.max(1, Math.min(FRAMES, Math.floor(clip.durationS)));
  const stepS = clip.durationS / count;
  return {
    times: Array.from({ length: count }, (_, i) => Math.round((i + 0.5) * stepS * 10) / 10),
    stepS,
    frameWidth: FRAME_WIDTH,
    frameHeight: Math.round((FRAME_WIDTH * clip.height) / clip.width / 2) * 2,
  };
}

/** ffmpeg arguments for one sheet. Every frame carries its number and lines at each tenth of its width. */
export function faceSheetArgs(req: { input: string; output: string; plan: FacePlan; fontFile: string }): string[] {
  const { stepS, times, frameWidth: w, frameHeight: h } = req.plan;
  const font = req.fontFile.replace(/\\/g, '/').replace(/:/g, '\\:');
  const filters = [
    `fps=fps=1/${stepS.toFixed(3)}:start_time=0:round=near`,
    `scale=${w}:${h}`,
    'setsar=1',
    ...Array.from({ length: 9 }, (_, i) => `drawbox=x=${Math.round((w * (i + 1)) / 10)}:y=0:w=1:h=ih:color=yellow@0.55:t=fill`),
    ...Array.from({ length: 9 }, (_, i) => `drawtext=fontfile='${font}':text='${(i + 1) * 10}':x=${Math.round((w * (i + 1)) / 10)}-tw/2:y=h-16:fontsize=13:fontcolor=yellow:box=1:boxcolor=black@0.8:boxborderw=2`),
    `drawtext=fontfile='${font}':text='#%{eif\\:n+1\\:d}':x=4:y=4:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=3`,
    `tile=${COLUMNS}x${Math.ceil(times.length / COLUMNS)}:padding=4`,
  ].join(',');
  return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', req.input, '-an', '-vf', filters, '-frames:v', '1', '-q:v', '3', '-update', '1', req.output];
}

export function buildFacePrompt(plan: FacePlan): string {
  return `The picture is a sheet of ${plan.times.length} frames from one short video, in order: left to right, then top to bottom. The white number in the corner of a frame is its number. The yellow lines stand at each tenth of the frame's width, with the per cent written at the bottom.

The video will be cropped to a narrow upright strip. For every frame say where the strip should be centred, as a per cent of the frame's width (0 = left edge, 100 = right edge).

Rules:
- "x" is the middle of the face of the main person: the one who speaks or acts, or whom the frame is about. Do not say who it is. Read the number off the yellow lines, to within 2 or 3 per cent.
- When nobody's face is seen but a person is the subject, take the middle of the person's head or body.
- The picture may itself be divided into several windows: take the window of the one who speaks.
- "x" is null when there is no person in the frame, or it is a title, a photo collage or a wide crowd.

Return "frames": one {"n", "x"} for every frame.`;
}

export function faceSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: { frames: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, x: { type: ['number', 'null'] } }, required: ['n', 'x'] } } },
    required: ['frames'],
  };
}

/** The places named by the model, one per frame that has one. */
export function parseFaces(text: string, plan: FacePlan): number[] {
  const raw = extractJson(text) as { frames?: unknown } | null;
  if (!raw || !Array.isArray(raw.frames)) return [];
  const byFrame = new Map<number, number>();
  for (const f of raw.frames as { n?: unknown; x?: unknown }[]) {
    if (typeof f?.n !== 'number' || typeof f.x !== 'number' || f.n < 1 || f.n > plan.times.length || f.x < 0 || f.x > 100) continue;
    byFrame.set(f.n, f.x);
  }
  return [...byFrame.values()];
}

/**
 * The "shift" of the upright frame (0 = left edge, 100 = right edge) that keeps the face in the most frames,
 * and of those the one nearest to the faces. `kept` says in how many of them it is inside.
 */
export function faceShift(faces: number[], source: { width: number; height: number }): { shift: number; kept: number } | null {
  if (faces.length === 0) return null;
  const strip = Math.min(1, (source.height * 9) / 16 / source.width) * 100;
  const free = 100 - strip;
  if (free <= 0) return null;
  // A face cut by the edge is not in the frame: a tenth of the strip on each side does not count.
  const near = strip * 0.4;
  let best = { shift: 50, kept: -1, off: Infinity };
  for (let shift = 0; shift <= 100; shift++) {
    const middle = (free * shift) / 100 + strip / 2;
    const away = faces.map((x) => Math.abs(x - middle));
    // At the edge of the picture the strip cannot be centred on the face; inside is enough there.
    const inside = away.filter((d, i) => d <= near || (Math.abs(faces[i]! - middle) < strip / 2 && (shift === 0 || shift === 100)));
    const off = inside.reduce((sum, d) => sum + d, 0);
    if (inside.length > best.kept || (inside.length === best.kept && off < best.off)) best = { shift, kept: inside.length, off };
  }
  return { shift: best.shift, kept: best.kept };
}
