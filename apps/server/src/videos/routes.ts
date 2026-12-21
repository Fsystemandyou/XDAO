/** The addresses of the tab "Видео". */
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import { z } from 'zod';
import { BIO_PEOPLE_MAX, BIO_RANGES_MAX, EDIT_LIMITS, HOOK_MAX, HOOK_SECONDS, JOIN_MAX, mp3Args, PARTS_MAX, parseEditLook, parseVideoEdit, parseVideoSite, parseYouTubeId, readHeight, SOURCE_MAX_S } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config } from '../config';
import { killTree } from '../killtree';
import { clipPoster } from '../clips/poster';
import { TooBig } from '../clips/own';
import { pool } from '../db';
import { findNiche } from '../feed';
import { byteRange } from '../range';
import { clipFile, clipFileName } from '../threads/package';
import { addYoutube, helperState, readCut } from './helper';
import { addFile, addLink, addPost, askBioScan, askHook, askJoin, askMake, askSplit, cancelVideo, listVideos, resetVideo, partsZip, previewVideo, removePreset, removeVideo, savePreset, soundOf, videoFile } from './videos';
import { ZIP_MAX_BYTES, zipLength, zipStream } from './zip';

const idOf = (req: FastifyRequest): number | null => {
  const raw = String((req.params as { id?: unknown }).id ?? '');
  return /^\d{1,9}$/.test(raw) && Number(raw) > 0 ? Number(raw) : null;
};
const nicheOf = (req: FastifyRequest) => findNiche(pool, String((req.params as { slug?: unknown }).slug ?? ''));
const answered = (reply: FastifyReply, problem: string | null) => (problem ? reply.code(409).send({ error: problem }) : reply.send({ ok: true }));
const bad = (reply: FastifyReply, error: string) => reply.code(400).send({ error });
const NO_NICHE = { error: 'Ниша не найдена.' };
const NO_VIDEO = { error: 'Видео не найдено.' };

/** The name of a file as the operator sees it: without the folder, the ending and signs that print nothing. */
/** The name in a download: a header holds only Latin letters, the second spelling carries the name as it is. */
const attachment = (fallback: string, name: string) =>
  `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

const tidy = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 120) || 'Видео';

/** `fileOnly`: the options of a route that takes a video file as it comes. */
export function videoRoutes(app: FastifyInstance, fileOnly: RouteShorthandOptions): void {
  app.get('/api/niches/:slug/videos', async (req, reply) => {
    const niche = await nicheOf(req);
    return niche ? listVideos(niche.id, await helperState()) : reply.code(404).send(NO_NICHE);
  });

  app.post('/api/niches/:slug/videos/link', async (req, reply) => {
    const niche = await nicheOf(req);
    if (!niche) return reply.code(404).send(NO_NICHE);
    const body = z.object({ url: z.string().max(500), name: z.string().max(300).optional(), startS: z.number().optional(), endS: z.number().nullable().optional(), height: z.number().int().optional() }).safeParse(req.body);
    const youtubeId = body.success ? parseYouTubeId(body.data.url) : null;
    const height = readHeight(body.data?.height);
    if (body.success && youtubeId) {
      const asked = readCut({ youtubeId, startS: body.data.startS ?? 0, endS: body.data.endS ?? null });
      // 1080 is what every download had before: the same stretch asked for as usual finds the one already here.
      const cut = asked && (height === 1080 ? asked : { ...asked, height });
      if (!cut) return bad(reply, 'Отрезок: до двух часов, конец позже начала.');
      return { id: await addYoutube(niche.id, body.data.name ? tidy(body.data.name.replace(/[\\/]/g, '-')) : `YouTube ${youtubeId}`, cut) };
    }
    const site = body.success ? parseVideoSite(body.data.url) : null;
    if (site) return { id: await addLink(niche.id, site.url, site.site, height) };
    const id = body.success ? await addPost(niche.id, body.data.url) : null;
    return id === null ? bad(reply, 'Нужна ссылка на пост в X, YouTube, TikTok, Instagram, VK или другой видеосайт.') : { id };
  });

  /** A hero's ready clip: a copy of it is edited here, the clip itself stays as it is. */
  app.post('/api/niches/:slug/videos/clip', async (req, reply) => {
    const niche = await nicheOf(req);
    if (!niche) return reply.code(404).send(NO_NICHE);
    const body = z.object({ clipId: z.number().int().positive().max(2_147_483_647) }).safeParse(req.body);
    const clip = body.success ? await clipFile(body.data.clipId) : null;
    if (!body.success || !clip || !existsSync(clip.path)) return reply.code(404).send({ error: 'Файл клипа не найден.' });
    return { id: await addFile(niche.id, tidy(await clipFileName(body.data.clipId)), createReadStream(clip.path)) };
  });

  app.post('/api/niches/:slug/videos/file', fileOnly, async (req, reply) => {
    const body = req.body as Readable | undefined;
    // Whatever comes is read to the end: otherwise the browser sees a broken connection, not the reason.
    const refuse = (error: string, status = 400) => {
      body?.resume?.();
      return reply.code(status).send({ error });
    };
    const niche = await nicheOf(req);
    if (!niche) return refuse(NO_NICHE.error, 404);
    if (!body || typeof body.pipe !== 'function') return refuse('Файл не пришёл.');
    try {
      return { id: await addFile(niche.id, tidy(String((req.query as { name?: unknown }).name ?? '')), body) };
    } catch (err) {
      if (err instanceof TooBig) return refuse('Файл больше 2 ГБ. Вырежьте нужную часть и загрузите её.');
      req.log.error({ err }, 'видео не принято');
      return refuse(err instanceof Error && /[а-яё]/i.test(err.message) ? err.message : 'Файл не дошёл целиком. Попробуйте ещё раз.');
    }
  });

  app.post('/api/videos/:id/make', async (req, reply) => {
    const id = idOf(req);
    const edit = parseVideoEdit(req.body);
    return id === null || !edit ? bad(reply, 'Неверные настройки ролика.') : answered(reply, await askMake(id, edit));
  });

  const hookAsk = z.object({
    ask: z.string().trim().max(HOOK_MAX.ask),
    startS: z.number().min(0).max(SOURCE_MAX_S),
    seconds: z.number().int().min(HOOK_SECONDS.min).max(HOOK_SECONDS.max),
    speed: z.number().int().min(EDIT_LIMITS.speed[0]).max(EDIT_LIMITS.speed[1]),
    face: z.boolean().optional(),
  }).refine((w) => w.face || w.ask.length > 0);
  app.post('/api/videos/:id/hook', async (req, reply) => {
    const id = idOf(req);
    const want = hookAsk.safeParse(req.body);
    return id === null || !want.success ? bad(reply, 'Напишите, какой хук нужен.') : answered(reply, await askHook(id, { ...want.data, ask: want.data.face ? 'Face Scan' : want.data.ask }));
  });

  const stretch = z.object({ startS: z.number().min(0).max(SOURCE_MAX_S), endS: z.number().min(0).max(SOURCE_MAX_S).nullable() });
  app.post('/api/videos/:id/split', async (req, reply) => {
    const id = idOf(req);
    const body = z.object({ ranges: z.array(stretch).min(1).max(PARTS_MAX), look: z.unknown().optional(), face: z.boolean().optional() }).safeParse(req.body);
    const look = body.success && body.data.look ? parseEditLook(body.data.look) : null;
    if (id === null || !body.success || (body.data.look && !look)) return bad(reply, 'Неверные отрезки или обработка.');
    return answered(reply, await askSplit(id, body.data.ranges, look, body.data.face === true));
  });

  app.post('/api/niches/:slug/videos/join', async (req, reply) => {
    const niche = await nicheOf(req);
    if (!niche) return reply.code(404).send(NO_NICHE);
    const body = z.object({ ids: z.array(z.number().int().positive().max(2_147_483_647)).min(1).max(JOIN_MAX) }).safeParse(req.body);
    if (!body.success) return bad(reply, 'Отметьте ролики для склейки.');
    const got = await askJoin(niche.id, body.data.ids);
    return typeof got === 'string' ? reply.code(409).send({ error: got }) : { id: got };
  });

  /** A new video with the BIO-SCAN HUD over chosen seconds of this one. */
  app.post('/api/videos/:id/bioscan', async (req, reply) => {
    const id = idOf(req);
    const body = z.object({ which: z.enum(['source', 'result']), ranges: z.array(stretch).min(1).max(BIO_RANGES_MAX), sfx: z.boolean(), zoom: z.boolean(), people: z.array(z.object({ name: z.string().max(40), age: z.number(), ig: z.string().max(40), match: z.number() })).max(BIO_PEOPLE_MAX).default([]) }).safeParse(req.body);
    if (id === null || !body.success) return bad(reply, 'Укажите таймкоды: например 0:00-0:10, 0:45-0:55.');
    const got = await askBioScan(id, { which: body.data.which, stretches: body.data.ranges, sfx: body.data.sfx, zoom: body.data.zoom, people: body.data.people });
    return typeof got === 'string' ? reply.code(409).send({ error: got }) : { id: got };
  });

  /** The sound alone, made while it is sent. */
  app.get('/api/videos/:id/mp3', async (req, reply) => {
    const id = idOf(req);
    const which = (req.query as { which?: string }).which === 'result' ? 'result' : 'source';
    const sound = id === null ? 'Видео не найдено.' : await soundOf(id, which);
    if (typeof sound === 'string') return reply.code(404).send({ error: sound });
    const child = spawn(config.ffmpegCommand, mp3Args(sound.path), { windowsHide: true, env: toolEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Then at the ordinary priority.
    }
    // The browser gave up: ffmpeg must not go on alone.
    req.raw.on('close', () => child.exitCode === null && killTree(child));
    return reply.header('content-type', 'audio/mpeg').header('cache-control', 'no-store').header('content-disposition', attachment(`sound-${id}.mp3`, `${sound.title}.mp3`)).send(child.stdout);
  });

  app.get('/api/videos/:id/parts.zip', async (req, reply) => {
    const id = idOf(req);
    const parts = id === null ? null : await partsZip(id);
    if (!parts) return reply.code(404).send({ error: 'Частей пока нет.' });
    const length = zipLength(parts.entries);
    if (length > ZIP_MAX_BYTES) return reply.code(409).send({ error: 'Части вместе больше 4 ГБ: скачайте их по одной.' });
    return reply.header('content-type', 'application/zip').header('content-length', length).header('cache-control', 'no-store').header('content-disposition', attachment(`parts-${id}.zip`, `${parts.title} - части.zip`)).send(zipStream(parts.entries));
  });

  app.post('/api/videos/:id/cancel', async (req, reply) => {
    const id = idOf(req);
    return id === null ? bad(reply, 'Неверный запрос.') : answered(reply, await cancelVideo(id));
  });

  app.post('/api/videos/:id/reset', async (req, reply) => {
    const id = idOf(req);
    return id === null ? bad(reply, 'Неверный запрос.') : answered(reply, await resetVideo(id));
  });

  app.post('/api/videos/:id/remove', async (req, reply) => {
    const id = idOf(req);
    return id === null ? bad(reply, 'Неверный запрос.') : answered(reply, await removeVideo(id));
  });

  app.get('/api/videos/:id/preview', async (req, reply) => {
    const id = idOf(req);
    const query = z.object({ at: z.coerce.number().min(0).max(86_400), edit: z.string().max(4000) }).safeParse(req.query);
    let edit = null;
    try {
      edit = query.success ? parseVideoEdit(JSON.parse(query.data.edit)) : null;
    } catch {
      // Not JSON: refused below.
    }
    if (id === null || !query.success || !edit) return bad(reply, 'Неверные настройки ролика.');
    const frame = await previewVideo(id, edit, query.data.at);
    if (!frame) return reply.code(404).send({ error: 'Кадр не получился.' });
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'no-store').send(frame);
  });

  for (const which of ['source', 'result'] as const) {
    app.get(`/api/videos/:id/${which}`, async (req, reply) => {
      const id = idOf(req);
      const file = id === null ? null : await videoFile(id, which);
      if (!file) return reply.code(404).send(NO_VIDEO);
      reply.header('content-type', 'video/mp4').header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600');
      if ((req.query as { download?: string }).download) {
        reply.header('content-disposition', attachment(`video-${id}.mp4`, `${file.title}.mp4`));
      }
      const range = byteRange(req.headers.range, file.bytes);
      if (range === 'unsatisfiable') return reply.code(416).header('content-range', `bytes */${file.bytes}`).send();
      if (range) {
        return reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${file.bytes}`).header('content-length', range.end - range.start + 1).send(createReadStream(file.path, range));
      }
      return reply.header('content-length', file.bytes).send(createReadStream(file.path));
    });
  }

  app.get('/api/videos/:id/poster', async (req, reply) => {
    const id = idOf(req);
    const file = id === null ? null : await videoFile(id, 'source');
    const poster = file && (await clipPoster(file));
    if (!poster) return reply.code(404).send(NO_VIDEO);
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(createReadStream(poster));
  });

  app.post('/api/niches/:slug/video-presets', async (req, reply) => {
    const niche = await nicheOf(req);
    if (!niche) return reply.code(404).send(NO_NICHE);
    const body = z.object({ name: z.string().max(200), look: z.unknown() }).safeParse(req.body);
    const look = body.success ? parseEditLook(body.data.look) : null;
    return !body.success || !look ? bad(reply, 'Неверные настройки пресета.') : answered(reply, await savePreset(niche.id, body.data.name, look));
  });

  app.post('/api/video-presets/:id/remove', async (req, reply) => {
    const id = idOf(req);
    return id === null ? bad(reply, 'Неверный запрос.') : answered(reply, await removePreset(id));
  });
}
