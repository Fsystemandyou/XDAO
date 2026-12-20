/** Finds where the upright frame should stand: shows a sheet of the clip's frames to a model that sees pictures. */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ClipStyle, buildFacePrompt, facePlan, faceSchema, faceSheetArgs, faceShift, parseFaces } from '@xdao/shared';
import { config } from '../config';
import { generateVisionJson } from '../llm';
import { run } from './cutter';
import { lastLine } from './lastline';
import { FONTS } from './look';
import { cleanClip } from './stylist';

const SHEET_TIMEOUT_MS = 60_000;

export interface FacePlace {
  shift: number;
  /** In how many of the frames with a person the face stays inside, out of how many. */
  kept: number;
  of: number;
}

/** Null when there is nobody to follow in the frames. Throws when a tool or the model fails. */
export async function findFace(clip: { path: string; width: number; height: number; durationS: number }): Promise<FacePlace | null> {
  const fontFile = FONTS.find((f) => existsSync(f));
  if (!fontFile) throw new Error('Не найден шрифт для подписи кадров.');
  const plan = facePlan(clip);
  const dir = await mkdtemp(join(tmpdir(), 'xdao-look-'));
  try {
    const output = join(dir, 'faces.jpg');
    const made = await run(config.ffmpegCommand, faceSheetArgs({ input: clip.path, output, plan, fontFile }), SHEET_TIMEOUT_MS, 'FFMPEG_COMMAND');
    const sheet = await readFile(output).catch(() => null);
    if (!sheet) throw new Error(`ffmpeg не сделал кадры: ${lastLine(made.stderr) || `код ${made.code}`}`);
    const faces = parseFaces((await generateVisionJson(buildFacePrompt(plan), [sheet], faceSchema())).text, plan);
    const place = faceShift(faces, clip);
    return place && { ...place, of: faces.length };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The same settings with the place found by the face, when the operator asked for that. Throws with a reason he can act on. */
export async function placedByFace(clipId: number, style: ClipStyle): Promise<ClipStyle> {
  const { byFace, ...look } = style;
  if (!byFace || style.frame !== 'vertical') return look;
  const clip = await cleanClip(clipId);
  if (!clip) throw new Error('Файл клипа не найден.');
  // Upright already: there is nothing to choose.
  if (clip.width * 16 <= clip.height * 9) return look;
  const place = await findFace(clip);
  if (!place) throw new Error('Людей в кадре панель не увидела. Выберите «место вручную» и поставьте кадр ползунком.');
  return { ...look, shift: place.shift };
}
