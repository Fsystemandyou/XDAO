/**
 * Face Scan: finds the faces in the first seconds of a video with the YuNet detector (models/), on this server.
 * Frames come from ffmpeg as raw squares and go to the detector one after another.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { resolve } from 'node:path';
import type { InferenceSession } from 'onnxruntime-node';
import { FACE_FPS, FACE_FRAME_BYTES, FACE_INPUT, faceFramesArgs, faceTargets, faceTensor, readFaces, type Face, type HookTarget } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config, repoRoot } from '../config';
import { killTree } from '../killtree';
import { lastLine } from '../clips/lastline';

const MODEL = resolve(repoRoot, 'apps/server/models/face_detection_yunet_2023mar.onnx');
/** About a tenth of a second of work for a second of video; far more than that is a hang. */
const timeoutMs = (seconds: number) => 5 * 60_000 + seconds * 2_000;

export const canFace = () => existsSync(MODEL);

let session: Promise<{ run: (frame: Uint8Array) => Promise<Face[]> }> | null = null;

/** Loaded once, at the first Face Scan: the panel starts as fast without it. */
function detector() {
  session ??= (async () => {
    const ort = await import('onnxruntime-node');
    const s: InferenceSession = await ort.InferenceSession.create(MODEL, { intraOpNumThreads: 4 });
    return {
      run: async (frame: Uint8Array) => {
        const out = await s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', faceTensor(frame), [1, 3, FACE_INPUT, FACE_INPUT]) });
        return readFaces(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data as Float32Array])));
      },
    };
  })().catch((err: unknown) => {
    session = null;
    throw err;
  });
  return session;
}

/** The faces of the stretch as targets of the hook, and how sure the detector was of the main one. */
export async function findFaces(input: string, startS: number, seconds: number, source: { width: number; height: number }, stop: AbortSignal): Promise<{ targets: HookTarget[]; score: number }> {
  const detect = await detector();
  const frames: { t: number; faces: Face[] }[] = [];
  const child = spawn(config.ffmpegCommand, faceFramesArgs(input, startS, seconds), { windowsHide: true, env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Then at the ordinary priority.
  }
  const close = () => killTree(child);
  stop.addEventListener('abort', close, { once: true });
  const timer = setTimeout(close, timeoutMs(seconds));
  let said = '';
  child.stderr.setEncoding('utf8').on('data', (c: string) => (said = (said + c).slice(-4000)));
  const ended = new Promise<number | null>((ok) => child.on('close', ok));
  try {
    let held: Buffer = Buffer.alloc(0);
    for await (const piece of child.stdout as AsyncIterable<Buffer>) {
      held = held.length ? Buffer.concat([held, piece]) : piece;
      while (held.length >= FACE_FRAME_BYTES) {
        const frame = held.subarray(0, FACE_FRAME_BYTES);
        frames.push({ t: frames.length / FACE_FPS, faces: await detect.run(frame) });
        held = held.subarray(FACE_FRAME_BYTES);
      }
    }
    const code = await ended;
    if (stop.aborted) throw new Error('Отменено.');
    if (code !== 0 && frames.length === 0) throw new Error(`ffmpeg не отдал кадры: ${lastLine(said) || `код ${code}`}`);
  } finally {
    clearTimeout(timer);
    stop.removeEventListener('abort', close);
  }
  return faceTargets(frames, source);
}
