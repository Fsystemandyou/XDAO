/**
 * BIO-SCAN HUD: runs apps/server/hud/biohud.py (Python with OpenCV) for one piece of a video.
 * The Python lives beside ffmpeg in C:\xdao-tools\hud-py, or where HUD_PYTHON says.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { resolve } from 'node:path';
import type { BioPerson } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config, repoRoot } from '../config';
import { killTree } from '../killtree';

const SCRIPT = resolve(repoRoot, 'apps/server/hud/biohud.py');
const MODELS = resolve(repoRoot, 'apps/server/models');
const MONO = ['C:/Windows/Fonts/consolab.ttf', 'C:/Windows/Fonts/consola.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf'];
const BOLD = ['C:/Windows/Fonts/segoeuib.ttf', 'C:/Windows/Fonts/arialbd.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'];

const python = () => process.env.HUD_PYTHON?.trim() || 'C:/xdao-tools/hud-py/Scripts/python.exe';
const first = (paths: string[]) => paths.find((p) => existsSync(p));

export const canBioScan = (): boolean =>
  existsSync(python()) && existsSync(SCRIPT) && ['face_detection_yunet_2023mar.onnx', 'yolov8n-pose.onnx'].every((m) => existsSync(resolve(MODELS, m))) && Boolean(first(MONO) && first(BOLD));

export interface HudPiece {
  input: string;
  fromS: number;
  toS: number;
  ranges: { startS: number; endS: number }[];
  fps: string;
  width: number;
  height: number;
  matrix: string;
  range: string;
  tags: string[];
  timescale: string;
  zoom: boolean;
  /** Game mode: made-up profiles shown on the cards. */
  people: BioPerson[];
  out: string;
  sfx: string;
}

export class HudStopped extends Error {}

/** Draws one piece; `onProgress` gets the stage (0 finding people, 1 drawing) and its share done. */
export function runHud(p: HudPiece, stop: AbortSignal, onProgress: (stage: 0 | 1, share: number) => void): Promise<{ frames: number; targets: number; sfx: boolean }> {
  const args = [
    '-I', SCRIPT, '--ffmpeg', config.ffmpegCommand, '--input', p.input, '--from', p.fromS.toFixed(6), '--to', p.toS.toFixed(6),
    '--ranges', JSON.stringify(p.ranges.map((r) => [r.startS, r.endS])), '--fps', p.fps, '--width', String(p.width), '--height', String(p.height),
    '--matrix', p.matrix, '--range', p.range, '--tags', JSON.stringify(p.tags), '--timescale', p.timescale, '--zoom', p.zoom ? '1' : '0', '--people', JSON.stringify(p.people),
    '--models', MODELS, '--font-mono', first(MONO)!, '--font-bold', first(BOLD)!, '--out', p.out, '--sfx', p.sfx,
  ];
  return new Promise((ok, fail) => {
    if (stop.aborted) return fail(new HudStopped());
    const child = spawn(python(), args, { windowsHide: true, env: { ...toolEnv(), OPENCV_LOG_LEVEL: 'ERROR' }, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Then at the ordinary priority.
    }
    let late = false;
    const close = () => killTree(child);
    stop.addEventListener('abort', close, { once: true });
    // About three seconds of work for a second of video; far more than that is a hang.
    const timer = setTimeout(() => {
      late = true;
      close();
    }, 10 * 60_000 + (p.toS - p.fromS) * 20_000);
    let said = '';
    let held = '';
    let done: { frames: number; targets: number; sfx: boolean } | null = null;
    child.stdout.setEncoding('utf8').on('data', (c: string) => {
      held += c;
      const lines = held.split(/\r?\n/);
      held = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^P (detect|draw) ([\d.]+)$/.exec(line.trim());
        if (m) onProgress(m[1] === 'detect' ? 0 : 1, Number(m[2]));
        else if (line.startsWith('DONE ')) done = JSON.parse(line.slice(5)) as typeof done;
      }
    });
    child.stderr.setEncoding('utf8').on('data', (c: string) => (said = (said + c).slice(-8000)));
    child.on('error', (err) => {
      clearTimeout(timer);
      fail(new Error(`Не удалось запустить Python для BIO-SCAN: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      stop.removeEventListener('abort', close);
      if (stop.aborted) return fail(new HudStopped());
      if (late) return fail(new Error('BIO-SCAN рисовался слишком долго и был остановлен. Возьмите отрезки покороче.'));
      if (code !== 0 || !done) {
        console.error(`${new Date().toISOString()} [видео] BIO-SCAN: Python вышел с кодом ${code}: ${said.slice(-1500)}`);
        const why = said.split(/\r?\n/).filter((l) => l.startsWith('ERROR')).at(-1) ?? said.trim().split(/\r?\n/).filter((l) => !/^\[ ?(WARN|INFO)/.test(l)).at(-1) ?? `код ${code}`;
        return fail(new Error(`BIO-SCAN не нарисовался: ${why.slice(0, 300)}`));
      }
      ok(done);
    });
  });
}
