/**
 * Videos from YouTube for the tab "Видео". YouTube gives this server none, so they are fetched by a small program on
 * the operator's own computer (tools/mac-helper): it asks for work, downloads the stretch and sends the file here.
 * It signs its requests with a key that opens these addresses and nothing else.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import { z } from 'zod';
import { helperJob, SOURCE_MAX_S, watchUrl, type HelperState, type YoutubeCut } from '@xdao/shared';
import { OWN_MAX_BYTES, TooBig, writeWhole } from '../clips/own';
import { COOKIES_MAX_BYTES, dropCookies, hasCookies, readCookies, saveCookies } from '../clips/cookies';
import { repoRoot } from '../config';
import { pool } from '../db';
import { dir, drop, lookInto, newName, pathOf } from './videos';

/** It asks every three seconds, but not while it downloads. */
const SEEN_S = 40;
/** Taken and not brought back: the computer fell asleep or was switched off. */
const GIVEN_UP_MIN = 20;
const MAX_TAKES = 3;

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');

export async function helperState(): Promise<HelperState> {
  if (hasCookies()) return 'server';
  const { rows } = await pool.query<{ known: boolean; awake: boolean }>(
    `select count(*) > 0 as known,
            coalesce(bool_or(seen_at > now() - $1 * interval '1 second'), false) or exists (select 1 from videos where work = 'away' and running and asked_at > now() - $2 * interval '1 minute') as awake
       from helpers where seen_at is not null`,
    [SEEN_S, GIVEN_UP_MIN],
  );
  return !rows[0]?.known ? 'none' : rows[0].awake ? 'on' : 'asleep';
}

/** The same stretch asked for again opens what is already here. */
export async function addYoutube(nicheId: number, name: string, cut: YoutubeCut): Promise<number> {
  const asked = JSON.stringify({ youtubeId: cut.youtubeId, startS: cut.startS, endS: cut.endS, ...(cut.height ? { height: cut.height } : {}) });
  const { rows: here } = await pool.query<{ id: string }>('select id from videos where niche_id = $1 and cut = $2::jsonb and (file_name is not null or work is not null) order by id desc limit 1', [nicheId, asked]);
  if (here[0]) return Number(here[0].id);
  const { rows } = await pool.query<{ id: string }>(
    `insert into videos (niche_id, name, source_url, cut, work, asked_at) values ($1, $2, $3, $4::jsonb, 'away', now()) returning id`,
    [nicheId, name, watchUrl(cut.youtubeId, cut.startS), asked],
  );
  return Number(rows[0]!.id);
}

async function next(): Promise<string> {
  await pool.query(
    `update videos set work = null, running = false, error = 'Компьютер с загрузчиком несколько раз не довёл загрузку до конца. Попробуйте ещё раз.'
      where work = 'away' and running and resumed >= $1 and asked_at < now() - $2 * interval '1 minute'`,
    [MAX_TAKES, GIVEN_UP_MIN],
  );
  const { rows } = await pool.query<{ id: string; cut: YoutubeCut }>(
    `update videos set running = true, asked_at = now(), resumed = resumed + 1
      where id = (select id from videos where work = 'away' and (not running or asked_at < now() - $1 * interval '1 minute') order by asked_at limit 1 for update skip locked)
      returning id, cut`,
    [GIVEN_UP_MIN],
  );
  return rows[0] ? helperJob(Number(rows[0].id), rows[0].cut) : '';
}

async function receive(id: number, body: Readable): Promise<boolean> {
  await mkdir(dir(), { recursive: true });
  const file = newName();
  await writeWhole(body, pathOf(file), OWN_MAX_BYTES);
  try {
    const is = await lookInto(pathOf(file));
    const { rowCount } = await pool.query(
      `update videos set file_name = $2, width = $3, height = $4, duration_s = $5, has_audio = $6, work = null, running = false, resumed = 0, error = null where id = $1 and running and work = 'away'`,
      [id, file, is.width, is.height, is.durationS, is.hasAudio],
    );
    if (!rowCount) await drop(file);
    return Boolean(rowCount);
  } catch (err) {
    await drop(file);
    throw err;
  }
}

/** What yt-dlp said, in words for the operator. */
export function whyNot(said: string): string {
  if (/not a bot|HTTP Error 429/i.test(said)) return 'YouTube сейчас не отдаёт ролики и вашему компьютеру. Попробуйте позже.';
  if (/confirm your age|age.restricted/i.test(said)) return 'Ролик с ограничением по возрасту, без входа в YouTube он не скачивается.';
  if (/private|unavailable|removed|members.only/i.test(said)) return 'Ролик закрыт или удалён.';
  const words = said.replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*)?/s, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 200);
  if (!words) return 'Ролик не скачался. Он может быть длиннее двух часов: впишите таймкоды.';
  return /[а-яё]/i.test(words) ? words : `Ролик не скачался: ${words}`;
}

const idOf = (req: FastifyRequest): number => {
  const raw = String((req.params as { id?: unknown }).id ?? '');
  return /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
};

/** Lets in the program with a known key, and notes that it is alive. */
const signed = async (req: FastifyRequest, reply: FastifyReply) => {
  const key = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization ?? '')?.[1];
  const known = key && (await pool.query('update helpers set seen_at = now() where key_hash = $1', [hashOf(key)])).rowCount;
  if (!known) return reply.code(401).send({ error: 'Загрузчик отключён в панели.' });
};

const cutBody = z
  .object({ youtubeId: z.string().regex(/^[A-Za-z0-9_-]{11}$/), startS: z.number().min(0).max(86_400), endS: z.number().min(0).max(86_400).nullable(), height: z.number().int().optional() })
  .refine((c) => c.endS === null || (c.endS > c.startS && c.endS - c.startS <= SOURCE_MAX_S));
export const readCut = (raw: unknown): YoutubeCut | null => cutBody.safeParse(raw).data ?? null;

export function helperRoutes(app: FastifyInstance, fileOnly: RouteShorthandOptions): void {
  app.get('/api/helper/state', async () => ({ state: await helperState() }));

  /** Gives the key once. Keys nobody has used are forgotten. */
  app.post('/api/helper/key', async () => {
    await pool.query(`delete from helpers where seen_at is null and created_at < now() - interval '1 day'`);
    const key = randomBytes(24).toString('hex');
    await pool.query('insert into helpers (key_hash) values ($1)', [hashOf(key)]);
    return { key };
  });

  /** The cookies of a YouTube account: taken in, never given back. */
  app.post('/api/youtube/cookies', { bodyLimit: COOKIES_MAX_BYTES }, async (req, reply) => {
    const read = Buffer.isBuffer(req.body) ? readCookies(req.body) : { problem: 'Файл не пришёл.' };
    if ('problem' in read) return reply.code(400).send({ error: read.problem });
    await saveCookies(read.text);
    // What waited and failed for want of them goes again.
    await pool.query(`update videos set work = 'away', running = false, error = null, asked_at = now(), resumed = 0 where cut is not null and file_name is null and work is null and error is not null and error <> 'Загрузка отменена.'`);
    return { ok: true };
  });

  app.post('/api/youtube/cookies/off', async () => {
    await dropCookies();
    return { ok: true };
  });

  app.post('/api/helper/off', async () => {
    await pool.query('delete from helpers');
    return { ok: true };
  });

  for (const name of ['install.sh', 'run.sh']) {
    // Saved on Windows, the lines may end in a way bash does not read.
    app.get(`/api/helper/${name}`, async (_req, reply) => reply.header('content-type', 'text/plain; charset=utf-8').header('cache-control', 'no-store').send((await readFile(join(repoRoot, 'tools', 'mac-helper', name), 'utf8')).replace(/\r/g, '')));
  }

  app.post('/api/helper/next', { preHandler: signed }, async (_req, reply) => reply.header('content-type', 'text/plain; charset=utf-8').send(await next()));

  app.post('/api/helper/:id/fail', { preHandler: signed, bodyLimit: 4096 }, async (req) => {
    await pool.query(`update videos set work = null, running = false, error = $2 where id = $1 and running and work = 'away'`, [idOf(req), whyNot(typeof req.body === 'string' ? req.body : '')]);
    return { ok: true };
  });

  app.post('/api/helper/:id/file', { ...fileOnly, preHandler: signed }, async (req, reply) => {
    const body = req.body as Readable | undefined;
    if (!body || typeof body.pipe !== 'function') return reply.code(400).send({ error: 'Файл не пришёл.' });
    try {
      // Taken back by the operator meanwhile: the file is dropped, and the program has nothing to repeat.
      return { ok: true, taken: await receive(idOf(req), body) };
    } catch (err) {
      req.log.error({ err }, 'файл загрузчика не принят');
      return reply.code(400).send({ error: err instanceof TooBig ? 'Файл больше 2 ГБ.' : 'Файл не принят.' });
    }
  });
}
