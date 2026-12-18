import { createReadStream, existsSync } from 'node:fs';
import type { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply } from 'fastify';
import { z } from 'zod';
import { LOGO_MAX_BYTES, OWN_STYLE_MAX, parseClipStyle, type PostsResponse } from '@xdao/shared';
import {
  addAccount,
  addSource,
  loadOverview,
  setAccountPaused,
  setSourceActive,
  type ActionResult,
} from './collect/overview';
import { loadAnalytics } from './analytics';
import { Auth, SESSION_COOKIE, clearedCookie, needsSession, readCookie, sessionCookie, startupProblem } from './auth';
import { clipPoster, sweepPosters } from './clips/poster';
import { loadClipStyle, previewStyle, readLogo, saveLogo } from './clips/stylist';
import { dropOwn, OWN_MAX_BYTES, receive, TooBig } from './clips/own';
import { config } from './config';
import { pool } from './db';
import { findNiche, loadFeed, loadFresh, saveRules } from './feed';
import { migrate } from './migrate';
import { byteRange } from './range';
import { createThreads } from './threads';
import { listDrafts, listToWrite, setHidden, setPosted } from './threads/drafts';
import { buildPackage, clipFile, clipFileName } from './threads/package';
import { askCheck, askAllChecks, askAllWrites, stopQueue, askAllClips, askClip, askOwnClip, clipRefusal, askEdit, askStyle, askTrim, askWrite, cancelJob, loadFacts, loadStyle, saveStyle, saveText, takeHero, undoText } from './threads/postjobs';
import { listThreads, loadThread } from './threads/results';
import { stopThread } from './threads/runner';

const unsafe = startupProblem(config.host, config.panelPassword, config.trustProxy);
if (unsafe) {
  console.error(unsafe);
  process.exit(1);
}

const app = Fastify({ logger: true, disableRequestLogging: true, trustProxy: config.trustProxy });
const auth = new Auth(config.panelPassword);

// Another site opened in the same browser must not press the panel's buttons: without a password
// nothing else would stop it. Browsers name the sender themselves, a page cannot forge this header.
app.addHook('onRequest', async (req, reply) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['sec-fetch-site'] === 'cross-site') {
    return reply.code(403).send({ error: 'Запрос пришёл с чужого сайта.' });
  }
});

// With a password set, every API call needs a session; signing in and asking "am I signed in" do not.
app.addHook('onRequest', async (req, reply) => {
  if (!auth.enabled) return;
  if (!needsSession(req.routeOptions.url)) return;
  if (!auth.valid(readCookie(req.headers.cookie, SESSION_COOKIE))) {
    return reply.code(401).send({ error: 'Нужен вход.' });
  }
});

app.get('/api/session', async (req) => ({
  required: auth.enabled,
  ok: !auth.enabled || auth.valid(readCookie(req.headers.cookie, SESSION_COOKIE)),
}));

app.post('/api/login', async (req, reply) => {
  const body = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: 'Введите пароль.' });
  const result = auth.login(req.ip, body.data.password);
  if (!result.ok) {
    if (result.retryAfterS) reply.header('retry-after', String(result.retryAfterS));
    return reply.code(result.retryAfterS ? 429 : 401).send({ error: result.error });
  }
  return reply.header('set-cookie', sessionCookie(result.token, req.protocol === 'https')).send({ ok: true });
});

app.post('/api/logout', async (req, reply) => {
  auth.logout(readCookie(req.headers.cookie, SESSION_COOKIE));
  return reply.header('set-cookie', clearedCookie()).send({ ok: true });
});

app.get('/api/health', async () => {
  await pool.query('select 1');
  return { ok: true };
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/feed', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadFeed(pool, niche);
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/fresh', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadFresh(pool, niche);
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/collect', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadOverview(niche.id);
});

const send = (reply: FastifyReply, result: ActionResult) =>
  result.ok ? reply.send({ ok: true }) : reply.code(result.status).send({ error: result.error });

const idParam = z.object({ id: z.coerce.number().int().positive() });

app.post<{ Params: { slug: string } }>('/api/niches/:slug/accounts', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  const body = z.object({ handle: z.string().min(1).max(40) }).safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: 'Укажите имя аккаунта.' });
  return send(reply, await addAccount(niche.id, body.data.handle));
});

app.post('/api/accounts/:id/pause', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный номер аккаунта.' });
  return send(reply, await setAccountPaused(params.data.id, true));
});

app.post('/api/accounts/:id/resume', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный номер аккаунта.' });
  return send(reply, await setAccountPaused(params.data.id, false));
});

const sourceBody = z.object({
  kind: z.enum(['account', 'list', 'search']),
  value: z.string().min(1).max(300),
  intervalMinutes: z.number().int().min(10).max(1440).default(30),
});

app.post<{ Params: { slug: string } }>('/api/niches/:slug/sources', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  const body = sourceBody.safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: 'Проверьте тип, значение и интервал (от 10 минут).' });
  return send(reply, await addSource(niche.id, body.data.kind, body.data.value, body.data.intervalMinutes));
});

app.post('/api/sources/:id/active', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ active: z.boolean() }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return send(reply, await setSourceActive(params.data.id, body.data.active));
});

const createThreadBody = z
  .object({
    niche: z.string().min(1),
    mode: z.enum(['similar_plot', 'same_hero']).default('similar_plot'),
    postId: z.string().regex(/^\d{5,25}$/).optional(),
    urls: z.array(z.string().max(500)).max(50).optional(),
  })
  .refine((b) => Boolean(b.postId) || (b.urls?.length ?? 0) > 0, {
    message: 'Нужен postId или хотя бы одна ссылка.',
  });

app.post('/api/threads', async (req, reply) => {
  const body = createThreadBody.safeParse(req.body);
  if (!body.success) {
    return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Неверный запрос.' });
  }
  const niche = await findNiche(pool, body.data.niche);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });

  const result = await createThreads(niche.id, body.data);
  return reply.code(result.threads.length > 0 ? 201 : 422).send(result);
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/analytics', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadAnalytics(niche);
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/threads', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return { threads: await listThreads(niche.id) };
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/posts', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return { posts: await listDrafts(niche.id), toWrite: await listToWrite(niche.id), minViews: niche.minViews } satisfies PostsResponse;
});

const rulesBody = z.object({ minViews: z.number().int().min(1000).max(100_000_000), windowHours: z.number().int().min(6).max(168) });

app.post<{ Params: { slug: string } }>('/api/niches/:slug/rules', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  const body = rulesBody.safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: 'Просмотров от 1000 до 100 миллионов, часов от 6 до 168.' });
  await saveRules(pool, niche.id, body.data);
  return { ok: true };
});

app.post<{ Params: { slug: string } }>('/api/niches/:slug/checks', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return answered(reply, await askAllChecks(niche.id));
});

app.post<{ Params: { slug: string } }>('/api/niches/:slug/writes', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return answered(reply, await askAllWrites(niche.id));
});

app.post<{ Params: { slug: string } }>('/api/niches/:slug/queue/stop', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return answered(reply, await stopQueue(niche.id));
});

app.post('/api/candidates/:id/posted', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ posted: z.boolean(), url: z.string().max(300).optional() }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await setPosted(params.data.id, body.data.posted, body.data.url?.trim() || null));
});

app.post('/api/candidates/:id/hidden', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ hidden: z.boolean() }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  if (!(await setHidden(params.data.id, body.data.hidden))) return reply.code(404).send({ error: 'Пост не найден.' });
  return { ok: true };
});

/** A request that either went through or comes back with words for the operator. */
const answered = (reply: FastifyReply, problem: string | null) => (problem ? reply.code(409).send({ error: problem }) : reply.send({ ok: true }));

app.get<{ Params: { slug: string } }>('/api/niches/:slug/style', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadStyle(niche.id);
});

const styleBody = z.object({ style: z.enum(['A', 'B', 'C', 'own']), long: z.boolean(), ownStyle: z.string().max(OWN_STYLE_MAX, `Описание стиля не длиннее ${OWN_STYLE_MAX} знаков.`) });
app.post<{ Params: { slug: string } }>('/api/niches/:slug/style', async (req, reply) => {
  const body = styleBody.safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Неверный запрос.' });
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return answered(reply, await saveStyle(niche.id, body.data));
});

app.get('/api/candidates/:id/facts', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return (await loadFacts(params.data.id)) ?? reply.code(404).send({ error: 'Факты по этой истории ещё не собирали.' });
});

app.post('/api/candidates/:id/write', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await askWrite(params.data.id));
});

app.post('/api/candidates/:id/take', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await takeHero(params.data.id));
});

app.post('/api/candidates/:id/clip', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  if (!req.body) return answered(reply, await askClip(params.data.id));
  const own = z.object({ url: z.string().min(5).max(300), startS: z.number().int().nullable(), endS: z.number().int().nullable() }).safeParse(req.body);
  if (!own.success) return reply.code(400).send({ error: 'Укажите ссылку на ролик YouTube.' });
  return answered(reply, await askClip(params.data.id, own.data));
});

/** The operator's own video file. It is written to the disk as it comes: it may be large. */
app.addContentTypeParser('application/x-clip', (_req, payload, done) => done(null, payload));
app.post('/api/candidates/:id/clip-file', { bodyLimit: OWN_MAX_BYTES }, async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const query = z.object({ from: z.coerce.number().int().optional(), to: z.coerce.number().int().optional() }).safeParse(req.query);
  const body = req.body as Readable | undefined;
  // Whatever comes is read to the end: otherwise the browser sees a broken connection, not the reason.
  const refuse = (error: string) => {
    body?.resume?.();
    return reply.code(400).send({ error });
  };
  if (!params.success || !query.success || !body || typeof body.pipe !== 'function') return refuse('Файл не пришёл.');
  const { from, to } = query.data;
  const edges = from !== undefined && to !== undefined ? { startS: from, endS: to } : null;
  const refusal = await clipRefusal(params.data.id, edges);
  if (refusal) return refuse(refusal);
  let file: string;
  try {
    file = await receive(params.data.id, body);
  } catch (err) {
    if (err instanceof TooBig) return refuse('Файл больше 2 ГБ. Вырежьте нужный отрезок и дайте его.');
    throw err;
  }
  const problem = await askOwnClip(params.data.id, file, edges);
  if (problem) await dropOwn(file);
  return answered(reply, problem);
});

app.post('/api/candidates/:id/check', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await askCheck(params.data.id));
});

app.post('/api/candidates/:id/edit', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ instruction: z.string().trim().min(3).max(1000) }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Напишите, что поправить: от 3 до 1000 знаков.' });
  return answered(reply, await askEdit(params.data.id, body.data.instruction));
});

app.post('/api/candidates/:id/text', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ text: z.string().trim().min(1).max(25_000) }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Текст пуст или слишком длинный.' });
  return answered(reply, await saveText(params.data.id, body.data.text));
});

app.post('/api/candidates/:id/undo', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await undoText(params.data.id));
});

app.post('/api/candidates/:id/cancel', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  await cancelJob(params.data.id);
  return { ok: true };
});

app.post('/api/clips/:id/trim', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const body = z.object({ startS: z.number().int(), endS: z.number().int() }).safeParse(req.body);
  if (!params.success || !body.success) return reply.code(400).send({ error: 'Укажите начало и конец в секундах.' });
  return answered(reply, await askTrim(params.data.id, body.data.startS, body.data.endS));
});

/* ---------- dressing a clip: frame, logo, colours ---------- */

app.get<{ Params: { slug: string } }>('/api/niches/:slug/clip-style', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  return loadClipStyle(niche.id);
});

app.get<{ Params: { slug: string } }>('/api/niches/:slug/logo', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  const logo = niche && (await readLogo(niche.id));
  if (!logo) return reply.code(404).send({ error: 'Логотип не загружен.' });
  return reply.header('content-type', logo.type).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600').send(logo.data);
});

app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
app.post<{ Params: { slug: string } }>('/api/niches/:slug/logo', { bodyLimit: LOGO_MAX_BYTES }, async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: 'Картинка не пришла.' });
  return answered(reply, await saveLogo(niche.id, req.body));
});

app.post('/api/clips/:id/style', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const style = parseClipStyle(req.body);
  if (!params.success || !style) return reply.code(400).send({ error: 'Неверные настройки оформления.' });
  return answered(reply, await askStyle(params.data.id, style));
});

app.get('/api/clips/:id/preview', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  const query = z.object({ at: z.coerce.number().min(0).max(600), style: z.string().max(500) }).safeParse(req.query);
  let style = null;
  try {
    style = query.success ? parseClipStyle(JSON.parse(query.data.style)) : null;
  } catch {
    // Not JSON: refused below.
  }
  if (!params.success || !query.success || !style) return reply.code(400).send({ error: 'Неверные настройки оформления.' });
  const frame = await previewStyle(params.data.id, style, query.data.at);
  if (!frame) return reply.code(404).send({ error: 'Кадр не получился.' });
  return reply.header('content-type', 'image/jpeg').header('cache-control', 'no-store').send(frame);
});

/** The cut clip, for the player in the hero's card. Answers byte ranges so the player can seek. */
app.get('/api/clips/:id/file', async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const file = Number.isInteger(id) ? await clipFile(id) : null;
  if (!file || !existsSync(file.path)) return reply.code(404).send({ error: 'Файл клипа не найден.' });

  reply.header('content-type', 'video/mp4').header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600');
  if ((req.query as { download?: string }).download) reply.header('content-disposition', `attachment; filename="${await clipFileName(id)}"`);
  const range = byteRange(req.headers.range, file.bytes);
  if (range === 'unsatisfiable') return reply.code(416).header('content-range', `bytes */${file.bytes}`).send();
  if (range) {
    return reply
      .code(206)
      .header('content-range', `bytes ${range.start}-${range.end}/${file.bytes}`)
      .header('content-length', range.end - range.start + 1)
      .send(createReadStream(file.path, range));
  }
  return reply.header('content-length', file.bytes).send(createReadStream(file.path));
});

/** A still of the cut clip: what a card shows until the clip is played. */
app.get('/api/clips/:id/poster', async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const file = Number.isInteger(id) ? await clipFile(id) : null;
  const poster = file && existsSync(file.path) ? await clipPoster(file) : null;
  if (!poster) return reply.code(404).send({ error: 'Кадр клипа не получился.' });
  // The address changes with the file, so the browser may keep the picture.
  return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(createReadStream(poster));
});

/** One archive per hero: the clip, the text of the post and a note with the sources. */
app.get('/api/candidates/:id/package', async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const pack = Number.isInteger(id) ? await buildPackage(id) : null;
  if (!pack) return reply.code(404).send({ error: 'Для этого героя пока нет ни клипа, ни текста.' });
  return reply
    .header('content-type', 'application/zip')
    .header('content-disposition', `attachment; filename="${pack.name}"`)
    .header('content-length', pack.zip.length)
    .send(pack.zip);
});

app.post('/api/threads/:id/clips', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный запрос.' });
  return answered(reply, await askAllClips(params.data.id));
});

app.post('/api/threads/:id/stop', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный номер нити.' });
  return answered(reply, await stopThread(params.data.id));
});

app.get('/api/threads/:id', async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return reply.code(400).send({ error: 'Неверный номер нити.' });
  const thread = await loadThread(params.data.id);
  return thread ?? reply.code(404).send({ error: 'Нить не найдена.' });
});

// In production the same process serves the built panel.
if (existsSync(config.panelDist)) {
  await app.register(fastifyStatic, { root: config.panelDist });
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply.code(404).send({ error: 'Не найдено.' });
  });
} else {
  app.log.warn(`Панель не собрана (${config.panelDist}). Выполните "npm run build".`);
}

async function shutdown(signal: string) {
  app.log.info(`${signal}: останавливаюсь`);
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  const applied = await migrate();
  if (applied.length) app.log.info(`Применены миграции: ${applied.join(', ')}`);
  await app.listen({ port: config.port, host: config.host });
  void sweepPosters().then((n) => n > 0 && app.log.info(`Убрано кадров от клипов, которых больше нет: ${n}`));
} catch (err) {
  app.log.error(err);
  await pool.end();
  process.exit(1);
}
