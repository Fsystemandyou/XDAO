/**
 * Dresses a ready clip by the operator's settings: an upright frame, the channel's logo, colours.
 * Always starts from the clean cut, so a look can be changed or taken off without losing quality.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { isPlain, LOGO_MAX_BYTES, parseClipStyle, parseProbe, pictureKind, PLAIN_STYLE, probeArgs, styleArgs, stylePreviewArgs, type ClipStyle } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { clipsDir, run, TAKEN_BACK } from './cutter';
import { lastLine } from './lastline';

const RENDER_TIMEOUT_MS = 10 * 60_000;
const PREVIEW_TIMEOUT_MS = 20_000;
const LOGO_MAX_SIDE = 4000;

const logoDir = () => join(config.mediaDir, 'logo');
export const logoPath = (name: string) => join(logoDir(), basename(name));

interface CleanClip {
  path: string;
  name: string;
  width: number;
  height: number;
  durationS: number;
  /** The dressed copy now in use, if any. */
  dressed: string | null;
  logo: string | null;
}

export async function cleanClip(clipId: number): Promise<CleanClip | null> {
  const { rows } = await pool.query<{ file_name: string | null; clean_name: string | null; width: number; height: number; duration_s: string | null; logo_name: string | null }>(
    `select k.file_name, k.clean_name, coalesce(k.clean_width, k.width) as width, coalesce(k.clean_height, k.height) as height, k.duration_s, n.logo_name
       from clips k
       join candidates c on c.id = k.candidate_id
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
      where k.id = $1 and k.verdict = 'ok' and k.file_state = 'ready'`,
    [clipId],
  );
  const row = rows[0];
  if (!row?.file_name || !row.width || !row.height) return null;
  const name = basename(row.clean_name ?? row.file_name);
  return {
    path: join(clipsDir(), name),
    name,
    width: row.width,
    height: row.height,
    durationS: Number(row.duration_s ?? 0),
    dressed: row.clean_name ? basename(row.file_name) : null,
    logo: row.logo_name ? logoPath(row.logo_name) : null,
  };
}

/** Makes the dressed file and puts it in place of the one shown before. Null on success; otherwise the reason, and nothing changes. */
export async function styleClip(clipId: number, style: ClipStyle, dropped?: () => Promise<boolean>): Promise<string | null> {
  const clip = await cleanClip(clipId);
  if (!clip) return 'Файл клипа не найден.';
  if (style.logo !== 'none' && !clip.logo) return 'Сначала загрузите логотип.';

  if (isPlain(style)) {
    const bytes = (await stat(clip.path)).size;
    await pool.query(
      `update clips set file_name = $2, file_bytes = $3, width = $4, height = $5, style = null, clean_name = null, clean_width = null, clean_height = null where id = $1`,
      [clipId, clip.name, bytes, clip.width, clip.height],
    );
  } else {
    const dir = await mkdtemp(join(tmpdir(), 'xdao-style-'));
    try {
      const out = join(dir, 'out.mp4');
      const made = await run(config.ffmpegCommand, styleArgs({ style, input: clip.path, width: clip.width, height: clip.height, logo: clip.logo, output: out }), RENDER_TIMEOUT_MS, 'FFMPEG_COMMAND');
      if (made.code !== 0) return `ffmpeg не оформил клип: ${lastLine(made.stderr) || `код ${made.code}`}`;
      const probe = parseProbe(JSON.parse((await run(config.ffprobeCommand, probeArgs(out), 60_000, 'FFPROBE_COMMAND')).stdout));
      // A file cut short by a full disk still opens; its length gives it away.
      if (!probe?.hasVideo || !probe.hasAudio || Math.abs(probe.durationS - clip.durationS) > 1) return 'Оформленный файл вышел неполным.';
      // Taken back while ffmpeg worked, or the clip was cut anew meanwhile: this file dresses a clip that is no more.
      if (await dropped?.()) return TAKEN_BACK;
      if ((await cleanClip(clipId))?.name !== clip.name) return 'Пока клип оформлялся, его обрезали заново. Оформите ещё раз.';
      const name = `${clipId}-${Date.now()}.mp4`;
      await copyFile(out, join(clipsDir(), name));
      await pool.query(
        `update clips set file_name = $2, file_bytes = $3, width = $4, height = $5, style = $6::jsonb, clean_name = $7, clean_width = $8, clean_height = $9 where id = $1`,
        [clipId, name, (await stat(out)).size, probe.width, probe.height, JSON.stringify(style), clip.name, clip.width, clip.height],
      );
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if (clip.dressed) await rm(join(clipsDir(), clip.dressed), { force: true }).catch(() => undefined);
  return null;
}

/** Previews are made one at a time: every move of a slider asks for one, and the processor also cuts clips. */
let previews: Promise<unknown> = Promise.resolve();

/** One frame of the clip through the same filters, as JPEG. Null when there is nothing to show. */
export function previewStyle(clipId: number, style: ClipStyle, atS: number): Promise<Buffer | null> {
  const mine = previews.then(() => makePreview(clipId, style, atS));
  previews = mine.catch(() => undefined);
  return mine;
}

async function makePreview(clipId: number, style: ClipStyle, atS: number): Promise<Buffer | null> {
  const clip = await cleanClip(clipId);
  if (!clip || (style.logo !== 'none' && !clip.logo)) return null;
  const dir = await mkdtemp(join(tmpdir(), 'xdao-style-'));
  try {
    const out = join(dir, 'frame.jpg');
    // The very end has no frame to take.
    const at = Math.min(Math.max(0, atS), Math.max(0, clip.durationS - 0.5));
    const made = await run(config.ffmpegCommand, stylePreviewArgs({ style, input: clip.path, width: clip.width, height: clip.height, logo: clip.logo, output: out }, at), PREVIEW_TIMEOUT_MS, 'FFMPEG_COMMAND');
    if (made.code !== 0) {
      console.error(`[клипы] просмотр оформления ${clipId}: ${lastLine(made.stderr)}`);
      return null;
    }
    return await readFile(out);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ---------- the niche's logo and last look ---------- */

export async function loadClipStyle(nicheId: number): Promise<{ style: ClipStyle; logo: string | null }> {
  const { rows } = await pool.query<{ clip_style: unknown; logo_name: string | null }>('select clip_style, logo_name from niches where id = $1', [nicheId]);
  return { style: parseClipStyle(rows[0]?.clip_style) ?? PLAIN_STYLE, logo: rows[0]?.logo_name ?? null };
}

export async function saveLogo(nicheId: number, picture: Buffer): Promise<string | null> {
  if (picture.length > LOGO_MAX_BYTES) return 'Картинка больше 2 МБ.';
  const kind = pictureKind(picture);
  if (!kind) return 'Нужна картинка PNG, JPEG или WebP.';
  await mkdir(logoDir(), { recursive: true });
  const name = `${nicheId}-${Date.now()}.${kind}`;
  const path = join(logoDir(), name);
  await writeFile(path, picture);
  const probed = await run(config.ffprobeCommand, probeArgs(path), 20_000, 'FFPROBE_COMMAND');
  // A still has no duration, so parseProbe does not fit here.
  let side = 0;
  try {
    const stream = (JSON.parse(probed.stdout) as { streams?: { width?: number; height?: number }[] }).streams?.[0];
    side = Math.min(stream?.width ?? 0, stream?.height ?? 0) > 0 ? Math.max(stream!.width!, stream!.height!) : 0;
  } catch {
    // Unreadable: refused below.
  }
  if (side === 0 || side > LOGO_MAX_SIDE) {
    await rm(path, { force: true });
    return side === 0 ? 'Картинка не читается, попробуйте другой файл.' : `Картинка слишком большая: сторона до ${LOGO_MAX_SIDE} точек.`;
  }
  const { rows } = await pool.query<{ old: string | null }>(
    `update niches n set logo_name = $2 from (select id, logo_name as old from niches where id = $1 for update) o where n.id = o.id returning o.old`,
    [nicheId, name],
  );
  if (rows[0]?.old) await rm(join(logoDir(), basename(rows[0].old)), { force: true }).catch(() => undefined);
  return null;
}

/** The picture itself, for the panel. */
export async function readLogo(nicheId: number): Promise<{ data: Buffer; type: string } | null> {
  const { logo } = await loadClipStyle(nicheId);
  if (!logo) return null;
  const data = await readFile(join(logoDir(), basename(logo))).catch(() => null);
  return data && { data, type: logo.endsWith('.png') ? 'image/png' : logo.endsWith('.webp') ? 'image/webp' : 'image/jpeg' };
}
