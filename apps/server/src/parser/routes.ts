/** The addresses of what the tab "Сбор" shows of it, and its controls. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { PARSER_HOURS, PARSER_MODES, parserHandle, type ParserMode } from '@xdao/shared';
import { config } from '../config';
import { addToParser, copyParser, parserMore, parserPosts, parserState, removeFromParser, removeGroup, runParser, saveGroup, saveParserSettings, scheduleGroup, scheduleParser, stopParser } from './parser';

const line = z.string().trim().min(1).max(200);
const groupName = z.string().trim().min(1).max(40);
/** Handles of X, also as "@name" or a link. One that cannot be read spoils the whole list: it would vanish without a word. */
const handles = z.array(z.string().max(200)).max(500).transform((all, ctx) =>
  all.map((raw) => parserHandle(raw) ?? (ctx.addIssue({ code: 'custom', message: raw.slice(0, 40) }), '')),
);
const hoursEvery = z.number().refine((h) => (PARSER_HOURS as readonly number[]).includes(h));
const settings = z
  .object({ searches: z.array(line).max(50), trends: z.array(line.max(100)).max(50), competitors: handles, words: z.array(line.max(60)).max(100), watchWords: z.boolean(), hours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(1).max(24)]).refine(([a, b]) => a < b), keepDays: z.number().int().min(1).max(365), onlyNew: z.boolean(), adaptive: z.boolean() })
  .partial()
  .strict();
const mode = z.enum(PARSER_MODES.map((m) => m.id) as [ParserMode, ...ParserMode[]]);
const answered = (reply: FastifyReply, problem: string | null) => (problem ? reply.code(409).send({ error: problem }) : reply.send({ ok: true }));
const bad = (reply: FastifyReply, error: string) => reply.code(400).send({ error });

const refusalOf = (error: z.ZodError, otherwise: string) => {
  const name = error.issues.find((i) => i.code === 'custom' && i.message !== 'Invalid input')?.message;
  return name ? `Это не имя аккаунта X: ${name}` : otherwise;
};

export function parserRoutes(app: FastifyInstance): void {
  app.get('/api/parser', async () => ({ parser: await parserState() }));

  const on = (path: string, work: (body: unknown, reply: FastifyReply) => Promise<unknown>) =>
    app.post(`/api/parser/${path}`, async (req, reply) => (config.parserUrl ? work(req.body, reply) : reply.code(404).send({ error: 'Парсер к панели не подключён.' })));

  on('run', async (raw, reply) => {
    const body = z.object({ mode, group: groupName.nullish() }).safeParse(raw);
    return body.success ? answered(reply, await runParser(body.data.mode, body.data.group ?? null)) : bad(reply, 'Выберите, что собирать.');
  });
  on('stop', async (_raw, reply) => answered(reply, await stopParser()));
  on('schedule', async (raw, reply) => {
    const body = z.object({ hours: hoursEvery, mode }).nullable().safeParse((raw as { plan?: unknown } | null)?.plan);
    return body.success ? answered(reply, await scheduleParser(body.data)) : bad(reply, 'Выберите, как часто собирать.');
  });
  const off = (reply: FastifyReply) => reply.code(404).send({ error: 'Парсер к панели не подключён.' });
  const shown = (reply: FastifyReply, answer: object | string) => (typeof answer === 'string' ? reply.code(409).send({ error: answer }) : reply.send(answer));
  app.get('/api/parser/more', async (_req, reply) => (config.parserUrl ? shown(reply, await parserMore()) : off(reply)));
  app.get('/api/parser/posts', async (req, reply) => {
    if (!config.parserUrl) return off(reply);
    const q = z.object({ q: z.string().max(200).default(''), account: z.string().max(200).default(''), page: z.coerce.number().int().min(1).max(100_000).default(1) }).safeParse(req.query);
    return q.success ? shown(reply, await parserPosts(q.data.q, q.data.account ? (parserHandle(q.data.account) ?? '-') : '', q.data.page)) : bad(reply, 'Запрос не прочитался.');
  });

  on('groups', async (raw, reply) => {
    const body = z.object({ name: groupName, accounts: handles, isNew: z.boolean().default(false) }).safeParse(raw);
    return body.success ? answered(reply, await saveGroup(body.data.name, [...new Set(body.data.accounts)], body.data.isNew)) : bad(reply, refusalOf(body.error, 'Нужно имя группы до 40 знаков.'));
  });
  on('groups/remove', async (raw, reply) => {
    const body = z.object({ name: groupName }).safeParse(raw);
    return body.success ? answered(reply, await removeGroup(body.data.name)) : bad(reply, 'Группа не названа.');
  });
  on('groups/schedule', async (raw, reply) => {
    const body = z.object({ name: groupName, hours: hoursEvery.nullable() }).safeParse(raw);
    return body.success ? answered(reply, await scheduleGroup(body.data.name, body.data.hours)) : bad(reply, 'Выберите, как часто собирать.');
  });
  on('settings', async (raw, reply) => {
    const body = settings.safeParse(raw);
    return body.success ? answered(reply, await saveParserSettings(body.data)) : bad(reply, refusalOf(body.error, 'Настройки не прочитались: проверьте часы и числа.'));
  });
  on('copy', async (_raw, reply) => answered(reply, await copyParser()));

  on('accounts', async (raw, reply) => {
    const body = z.object({ name: z.string().max(200), remove: z.boolean().optional() }).safeParse(raw);
    const name = body.success ? parserHandle(body.data.name) : null;
    if (!body.success || !name) return bad(reply, 'Нужно имя аккаунта X, например @name.');
    return answered(reply, await (body.data.remove ? removeFromParser(name) : addToParser(name)));
  });
}
