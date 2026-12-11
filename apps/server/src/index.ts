import { createReadStream, existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  addAccount,
  addSource,
  loadOverview,
  setAccountPaused,
  setSourceActive,
  type ActionResult,
} from './collect/overview';
import { loadAnalytics } from './analytics';
import { Auth, SESSION_COOKIE, clearedCookie, readCookie, sessionCookie, startupProblem } from './auth';
import { config } from './config';
import { pool } from './db';
import { findNiche, loadFeed } from './feed';
import { migrate } from './migrate';
import { byteRange } from './range';
import { createThreads } from './threads';
import { buildPackage, clipFile } from './threads/package';
import { listThreads, loadThread } from './threads/results';

const unsafe = startupProblem(config.host, config.panelPassword);
if (unsafe) {
  console.error(unsafe);
  process.exit(1);
}

const app = Fastify({ logger: true, trustProxy: config.trustProxy });
const auth = new Auth(config.panelPassword);

// With a password set, every API call needs a session; signing in and asking "am I signed in" do not.
app.addHook('onRequest', async (req, reply) => {
  if (!auth.enabled) return;
  const path = req.url.split('?')[0] ?? '';
  if (!path.startsWith('/api/') || path === '/api/login' || path === '/api/session') return;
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

/** The cut clip, for the player in the hero's card. Answers byte ranges so the player can seek. */
app.get('/api/clips/:id/file', async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const file = Number.isInteger(id) ? await clipFile(id) : null;
  if (!file || !existsSync(file.path)) return reply.code(404).send({ error: 'Файл клипа не найден.' });

  reply.header('content-type', 'video/mp4').header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600');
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
} catch (err) {
  app.log.error(err);
  await pool.end();
  process.exit(1);
}
