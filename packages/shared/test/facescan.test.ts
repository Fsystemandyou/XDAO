import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACE_INPUT, faceContent, faceFramesArgs, faceHookText, faceMesh, faceTargets, faceTensor, hookDrawing, readFaces, type Face, type HookView } from '../src/index';

/** Detector outputs with one face in the cell (col, row) of stride 32 and nothing anywhere else. */
function outputs(cells: { col: number; row: number; score: number }[]) {
  const out: Record<string, Float32Array> = {};
  for (const s of [8, 16, 32]) {
    const n = (FACE_INPUT / s) ** 2;
    out[`cls_${s}`] = new Float32Array(n);
    out[`obj_${s}`] = new Float32Array(n);
    out[`bbox_${s}`] = new Float32Array(n * 4);
    out[`kps_${s}`] = new Float32Array(n * 10);
  }
  for (const { col, row, score } of cells) {
    const i = row * (FACE_INPUT / 32) + col;
    out.cls_32![i] = score;
    out.obj_32![i] = 1;
    out.bbox_32!.set([0.5, 0.5, Math.log(4), Math.log(5)], i * 4);
    out.kps_32!.set([0.2, 0.3, 0.8, 0.3, 0.5, 0.6, 0.3, 0.9, 0.7, 0.9], i * 10);
  }
  return out;
}

test('the detector outputs are read as faces: box, sureness, points; the doubtful and repeats are dropped', () => {
  const faces = readFaces(outputs([{ col: 5, row: 4, score: 0.9 }, { col: 15, row: 2, score: 0.3 }]));
  assert.equal(faces.length, 1);
  const f = faces[0]!;
  assert.ok(Math.abs(f.score - Math.sqrt(0.9)) < 1e-6);
  // Centre (5.5, 4.5) cells of 32 px, 4 x 5 cells large.
  assert.deepEqual([f.x, f.y, f.w, f.h].map((v) => Math.round(v)), [112, 64, 128, 160]);
  assert.deepEqual(f.marks.slice(0, 2).map((v) => Math.round(v * 10) / 10), [166.4, 137.6]);
  // Two boxes over the same face: the surer one stays.
  const both = readFaces(outputs([{ col: 5, row: 4, score: 0.9 }, { col: 6, row: 4, score: 0.8 }]));
  assert.equal(both.length, 1);
});

test('frames come as raw BGR squares, and are turned into planes for the detector', () => {
  const args = faceFramesArgs('in.mp4', 3, 5);
  assert.match(args[args.indexOf('-vf') + 1]!, /fps=10,scale=640:640:force_original_aspect_ratio=decrease,pad=640:640:0:0/);
  assert.deepEqual(args.slice(-5), ['-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1']);
  const px = new Uint8Array(FACE_INPUT * FACE_INPUT * 3);
  px.set([10, 20, 30], 0);
  const t = faceTensor(px);
  const n = FACE_INPUT * FACE_INPUT;
  assert.deepEqual([t[0], t[n], t[2 * n]], [10, 20, 30]);
  assert.deepEqual(faceContent({ width: 1920, height: 1080 }), { w: 640, h: 360 });
});

const face = (x: number, y: number, w = 80, score = 0.9): Face => ({ x, y, w, h: w * 1.2, score, marks: [x + 20, y + 40, x + 60, y + 40, x + 40, y + 60, x + 25, y + 80, x + 55, y + 80] });

test('faces are linked into people; the one seen longest and largest leads, a glimpse is left out', () => {
  const frames = Array.from({ length: 20 }, (_, i) => ({
    t: i / 10,
    faces: [face(100 + i * 2, 100, 90), ...(i < 15 ? [face(400, 120, 60, 0.8)] : []), ...(i === 7 ? [face(500, 250, 50)] : [])],
  }));
  const { targets, score } = faceTargets(frames, { width: 1920, height: 1080 });
  assert.equal(targets.length, 2);
  assert.equal(targets[0]!.main, true);
  assert.equal(targets[0]!.label, 'FACE 01');
  assert.equal(targets[0]!.path.length, 20);
  assert.ok(Math.abs(score - 0.9) < 1e-6);
  // Shares of the picture: 640 x 360 of the square is the frame.
  const p = targets[0]!.path[0]!;
  assert.ok(Math.abs(p.y - 100 / 360) < 1e-6 && p.m!.length === 10);
  assert.equal(faceTargets([{ t: 0, faces: [face(10, 10, 10)] }], { width: 1920, height: 1080 }).targets.length, 0);
});

test('the words of the scan say only what was measured', () => {
  const t = faceHookText(5, { faces: 2, score: 0.934, levels: Array(75).fill(60) });
  assert.equal(t.status, 'FACES IN FRAME: 2 · TRACKING');
  assert.deepEqual(t.rows.map((r) => r.value), ['2', '93%', 'EYES · NOSE · MOUTH', 'SPEAKING']);
  assert.equal(faceHookText(5, { faces: 1, score: 0.9, levels: [] }).rows[3]!.value, 'NO SOUND');
  // Everything drawn on the video is in English.
  assert.ok(![t.title, t.badge, t.status, ...t.tags, ...t.rows.flatMap((r) => [r.key, r.value])].some((s) => /[А-Яа-яЁё]/.test(s)));
});

test('the lips open with the sound', () => {
  const pts: [number, number][] = [[100, 100], [160, 100], [130, 130], [110, 160], [150, 160]];
  const quiet = faceMesh(pts, 0);
  const loud = faceMesh(pts, 100);
  const gap = (m: ReturnType<typeof faceMesh>) => Math.max(...m.lips.flat().map((p) => p[1])) - Math.min(...m.lips.flat().map((p) => p[1]));
  assert.ok(gap(loud) > gap(quiet) + 10);
  assert.equal(quiet.dots.length, 13);
  assert.ok(quiet.net.length > 20);
});

test('a hook with faces draws the mesh on the stage and in the close view', () => {
  const path = Array.from({ length: 30 }, (_, i) => ({ t: i / 10, x: 0.4, y: 0.3, w: 0.12, h: 0.25, fx: 0.46, fy: 0.42, m: [0.43, 0.38, 0.49, 0.38, 0.46, 0.43, 0.44, 0.48, 0.48, 0.48] }));
  const view: HookView = {
    text: faceHookText(3, { faces: 1, score: 0.9, levels: Array(60).fill(50) }),
    track: { startS: 0, watchedS: 3, targets: [{ label: 'FACE 01', main: true, path }], levels: Array(60).fill(50), said: null, face: true },
    look: { speed: 100, zoom: 0, mirror: false, frame: 'source', shift: 50 },
    source: { width: 1920, height: 1080 },
    size: { width: 1920, height: 1080 },
  };
  const ass = hookDrawing(view, 0);
  assert.match(ass, /FACE ZOOM/);
  assert.match(ass, /02 \/ FACE DATA/);
  const meshLines = ass.split('\n').filter((l) => /^Dialogue: 6,/.test(l) && /\\p1/.test(l));
  // Every fifteenth of a second: once on the stage, once in the close view.
  assert.equal(meshLines.filter((l) => l.startsWith('Dialogue: 6,0:00:00.00')).length, 2);
  const plain = hookDrawing({ ...view, track: { ...view.track, face: false } }, 0);
  assert.doesNotMatch(plain, /FACE ZOOM/);
});

test('the mesh goes with the face: after a cut it does not hang where the face was', () => {
  const path = Array.from({ length: 20 }, (_, i) => ({ t: i / 10, x: 0.4, y: 0.3, w: 0.12, h: 0.25, fx: 0.46, fy: 0.42, m: [0.43, 0.38, 0.49, 0.38, 0.46, 0.43, 0.44, 0.48, 0.48, 0.48] }));
  const view: HookView = {
    text: faceHookText(5, { faces: 1, score: 0.9, levels: [] }),
    track: { startS: 0, watchedS: 5, targets: [{ label: 'FACE 01', main: true, path }], levels: [], said: null, face: true },
    look: { speed: 100, zoom: 0, mirror: false, frame: 'source', shift: 50 },
    source: { width: 1920, height: 1080 },
    size: { width: 1920, height: 1080 },
  };
  const ass = hookDrawing(view, 0);
  assert.match(ass, /Dialogue: 6,0:00:01\.80/);
  assert.doesNotMatch(ass, /Dialogue: 6,0:00:02\.(4|5|6)/);
});
