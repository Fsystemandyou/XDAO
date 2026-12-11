import { existsSync } from 'node:fs';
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
import { config } from './config';
import { pool } from './db';
import { findNiche, loadFeed } from './feed';
import { migrate } from './migrate';
import { createThreads } from './threads';
import { listThreads, loadThread } from './threads/results';

const app = Fastify({ logger: true });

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
