import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import type { AccountInfo } from '@xdao/shared';
import Fastify from 'fastify';
import { z } from 'zod';
import { config } from './config';
import { pool } from './db';
import { findNiche, loadFeed } from './feed';
import { migrate } from './migrate';
import { createThreads } from './threads';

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

app.get<{ Params: { slug: string } }>('/api/niches/:slug/accounts', async (req, reply) => {
  const niche = await findNiche(pool, req.params.slug);
  if (!niche) return reply.code(404).send({ error: 'Ниша не найдена.' });
  const { rows } = await pool.query<{
    id: number;
    handle: string;
    status: AccountInfo['status'];
    last_seen_at: Date | null;
    note: string | null;
  }>('select id, handle, status, last_seen_at, note from accounts where niche_id = $1 order by handle', [niche.id]);
  const accounts: AccountInfo[] = rows.map((r) => ({
    id: r.id,
    handle: r.handle,
    status: r.status,
    lastSeenAt: r.last_seen_at ? r.last_seen_at.toISOString() : null,
    note: r.note,
  }));
  return { accounts };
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
