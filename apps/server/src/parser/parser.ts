/**
 * Speaks to the team's own collector of posts, a separate program on this server (PARSER_URL in .env).
 * The panel only looks and presses its buttons: what it reads from X and how is its own affair. Its answers never go
 * to the browser as they are, see shared/parser.ts. Its settings hold the keys of its accounts: they are read here
 * only to take the named fields out of them, and its keys, proxies and counters are not changed from the panel.
 */
import { noParser, readParser, readParserMore, readParserPosts, searchesFor, type ParserMode, type ParserMore, type ParserPosts, type ParserSettings, type ParserState } from '@xdao/shared';
import { config } from '../config';

const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Only on this very machine: its answers are not protected on the way. */
export function parserAddress(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && LOCAL.has(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly why: string,
  ) {
    super(why);
  }
}

async function call(path: string, body?: unknown, waitMs = 8000): Promise<unknown> {
  const base = parserAddress(config.parserUrl);
  if (!base) throw new Refused(0, 'address');
  const res = await fetch(`${base}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(waitMs),
  });
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Refused(res.status, String((answer as { error?: unknown } | null)?.error ?? ''));
  return answer;
}

function said(err: unknown): string {
  if (err instanceof Refused) {
    if (err.why === 'address') return 'В PARSER_URL должен стоять адрес на этом же сервере, например http://127.0.0.1:5000.';
    if (err.status === 401) return 'Парсер просит вход. Отключите в нём пароль и закройте его порт снаружи: тогда он будет доступен только панели.';
    if (err.why === 'already_running') return 'Парсер уже работает.';
    if (err.why === 'not_running') return 'Парсер сейчас ничего не собирает.';
    return `Парсер ответил ошибкой ${err.status}.`;
  }
  return 'Парсер не отвечает: программа не запущена или зависла.';
}

export async function parserState(): Promise<ParserState | null> {
  if (!config.parserUrl) return null;
  try {
    const [status, progress, accounts, stats, logs, keys, groups] = await Promise.all([call('status'), call('progress'), call('accounts'), call('stats/accounts'), call('logs?offset=0'), call('token-pool'), call('groups')]);
    return readParser({ status, progress, accounts, stats, logs, keys, groups });
  } catch (err) {
    return noParser(said(err));
  }
}

/** Each gives the reason of a refusal, or null when it is done. */
const act = async (path: string, body: unknown): Promise<string | null> => {
  try {
    await call(path, body);
    return null;
  } catch (err) {
    return said(err);
  }
};
const modeOf = (mode: ParserMode) => (mode === 'full' ? null : mode);

// The list of accounts is never sent along: the parser would put it in place of its own.
// A group has meaning only for the accounts.
export const runParser = (mode: ParserMode, group: string | null = null) => act('scrape', group ? { mode: 'accounts', group } : { mode: modeOf(mode) });
export const stopParser = () => act('scrape/stop', {});
export const addToParser = (account: string) => act('accounts/add', { account });
export const removeFromParser = (account: string) => act('accounts/remove', { account });

export async function scheduleParser(plan: { hours: number; mode: ParserMode } | null): Promise<string | null> {
  // It does not change a schedule that is on: the old one is taken off first.
  const off = await act('auto/stop', {});
  return off ?? (plan ? act('auto/start', { interval: plan.hours * 3600, mode: modeOf(plan.mode) }) : null);
}

/** It reads all its files for these, and there are many. */
const SLOW_MS = 30_000;

/** The reason in words instead of the answer, when there is none. */
async function told<T>(work: () => Promise<T>): Promise<T | string> {
  try {
    return await work();
  } catch (err) {
    return said(err);
  }
}

export const parserPosts = (q: string, account: string, page: number): Promise<ParserPosts | string> =>
  told(async () => readParserPosts(await call(`posts?${new URLSearchParams({ q, account, page: String(page) })}`, undefined, SLOW_MS)));

export const parserMore = (): Promise<ParserMore | string> =>
  told(async () => {
    const [config, schedules, alerts, days, files, copies, health, delivery] = await Promise.all([call('config'), call('groups/schedules'), call('alerts'), call('stats/daily', undefined, SLOW_MS), call('results', undefined, SLOW_MS), call('backups'), call('health'), call('xdao', undefined, SLOW_MS)]);
    return readParserMore({ config, schedules, alerts, days, files, copies, health, delivery });
  });

export const saveGroup = (name: string, accounts: string[], isNew: boolean): Promise<string | null> =>
  told(async () => {
    const known = (await call('groups')) as Record<string, unknown>;
    // Making a group over one with the same name would empty it; changing one that is gone would do nothing, in silence.
    if (isNew === name in known) return isNew ? 'Группа с таким именем уже есть.' : 'Этой группы в парсере уже нет.';
    await call('groups', { action: isNew ? 'create' : 'set_accounts', name, accounts });
    return null;
  });

export const removeGroup = (name: string): Promise<string | null> =>
  told(async () => {
    await call('groups/schedules', { action: 'delete', group: name });
    await call('groups', { action: 'delete', name });
    return null;
  });

export const scheduleGroup = (name: string, hours: number | null): Promise<string | null> =>
  told(async () => {
    // A running timer keeps its old pace: it is taken off first.
    await call('groups/schedules', { action: 'delete', group: name });
    if (hours === null) return null;
    await call('groups/schedules', { group: name, interval: hours * 3600, enabled: true });
    await call('groups/schedules/start', {});
    return null;
  });

/** Only what was changed is sent. */
export const saveParserSettings = (s: Partial<ParserSettings>): Promise<string | null> =>
  told(async () => {
    const config: Record<string, unknown> = {
      ...(s.searches && { search_queries: searchesFor(s.searches, await call('config')) }),
      ...(s.trends && { trend_queries: s.trends }),
      ...(s.competitors && { competitor_accounts: s.competitors }),
      ...(s.keepDays !== undefined && { data_retention_days: s.keepDays }),
    };
    if (Object.keys(config).length > 0) await call('config/import', config);
    const smart = { ...(s.hours && { active_hours: s.hours }), ...(s.onlyNew !== undefined && { only_new_tweets: s.onlyNew }), ...(s.adaptive !== undefined && { adaptive_limit: s.adaptive }) };
    if (Object.keys(smart).length > 0) await call('smart', smart);
    const alerts = { ...(s.words && { keywords: s.words }), ...(s.watchWords !== undefined && { enabled: s.watchWords }) };
    if (Object.keys(alerts).length > 0) await call('alerts/config', alerts);
    return null;
  });

export const copyParser = (): Promise<string | null> => told(async () => (await call('backup', {}, 60_000), null));
