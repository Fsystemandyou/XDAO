/** The addresses of the tab "Видео". */
import { createReadStream, existsSync } from 'node:fs';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import { z } from 'zod';
import { EDIT_LIMITS, HOOK_MAX, HOOK_SECONDS, parseEditLook, parseVideoEdit, SOURCE_MAX_S } from '@xdao/shared';
import { clipPoster } from '../clips/poster';
import { TooBig } from '../clips/own';
import { pool } from '../db';
import { findNiche } from '../feed';
import { byteRange } from '../range';
import { clipFile, clipFileName } from '../threads/package';
import { addFile, addPost, askHook, askMake, cancelVideo, listVideos, previewVideo, removePreset, removeVideo, savePreset, videoFile } from './videos';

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
const tidy = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 120) || 'Видео';

/** `fileOnly`: the options of a route that takes a video file as it comes. */
export function videoRoutes(app: FastifyInstance, fileOnly: RouteShorthandOptions): void {
  app.get('/api/niches/:slug/videos', async (req, reply) => {
    const niche = await nicheOf(req);
    return niche ? listVideos(niche.id) : reply.code(404).send(NO_NICHE);
  });

  app.post('/api/niches/:slug/videos/link', async (req, reply) => {
    const niche = await nicheOf(req);
    if (!niche) return reply.code(404).send(NO_NICHE);
    const body = z.object({ url: z.string().max(500) }).safeParse(req.body);
    const id = body.success ? await addPost(niche.id, body.data.url) : null;
    return id === null ? bad(reply, 'Нужна ссылка на пост в X, например https://x.com/имя/status/123. Ролик с YouTube загрузите файлом.') : { id };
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
    ask: z.string().trim().min(1).max(HOOK_MAX.ask),
    startS: z.number().min(0).max(SOURCE_MAX_S),
    seconds: z.number().int().min(HOOK_SECONDS.min).max(HOOK_SECONDS.max),
    speed: z.number().int().min(EDIT_LIMITS.speed[0]).max(EDIT_LIMITS.speed[1]),
  });
  app.post('/api/videos/:id/hook', async (req, reply) => {
    const id = idOf(req);
    const want = hookAsk.safeParse(req.body);
    return id === null || !want.success ? bad(reply, 'Напишите, какой хук нужен.') : answered(reply, await askHook(id, want.data));
  });

  app.post('/api/videos/:id/cancel', async (req, reply) => {
    const id = idOf(req);
    return id === null ? bad(reply, 'Неверный запрос.') : answered(reply, await cancelVideo(id));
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
        // A header holds only Latin letters; the second spelling carries the name as it is.
        const encoded = encodeURIComponent(`${file.title}.mp4`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        reply.header('content-disposition', `attachment; filename="video-${id}.mp4"; filename*=UTF-8''${encoded}`);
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
