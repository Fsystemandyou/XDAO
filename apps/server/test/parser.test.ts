import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import Fastify from 'fastify';
import { config } from '../src/config';
import { parserAddress } from '../src/parser/parser';
import { parserRoutes } from '../src/parser/routes';

/** A parser that only remembers what it was asked: nothing is read from X here. */
const asked: { path: string; body: unknown }[] = [];
let refuse: { path: string; status: number; error: string } | null = null;
let fake: Server;
const app = Fastify();
const usual = config.parserUrl;
const tell = (path: string, payload: object) => app.inject({ method: 'POST', url: `/api/parser/${path}`, payload });

before(async () => {
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const path = req.url!.replace('/api/', '');
      if (req.method === 'POST') asked.push({ path, body: JSON.parse(raw) });
      res.setHeader('content-type', 'application/json');
      if (refuse?.path === path) {
        res.statusCode = refuse.status;
        return res.end(JSON.stringify({ error: refuse.error }));
      }
      const answers: Record<string, unknown> = { status: { running: null, last_jobs: [], auto: null }, accounts: ['one'], progress: {}, 'stats/accounts': { accounts: [] }, config: { auth_tokens: ['ab12cd34'.repeat(5)], search_queries: [{ query: 'a', limit: 30 }] }, groups: { DeFi: ['one'] }, 'logs?offset=0': { lines: [`key ${'ab12cd34'.repeat(5)}`] } };
      return res.end(JSON.stringify(answers[path] ?? { ok: true }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  (config as { parserUrl: string }).parserUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  parserRoutes(app);
});
after(async () => {
  (config as { parserUrl: string }).parserUrl = usual;
  await app.close();
  fake.close();
});

describe('the parser is run from the panel', () => {
  it('shows its state and no account key', async () => {
    const res = await app.inject('/api/parser');
    assert.deepEqual(res.json().parser.accounts.map((a: { name: string }) => a.name), ['one']);
    assert.ok(!res.body.includes('ab12cd34'));
  });

  it('starts, stops and schedules, never sending a list of accounts in place of its own', async () => {
    asked.length = 0;
    for (const [path, body] of [['run', { mode: 'full' }], ['run', { mode: 'search' }], ['stop', {}], ['schedule', { plan: { hours: 3, mode: 'accounts' } }], ['schedule', { plan: null }]] as const) assert.equal((await tell(path, body)).statusCode, 200, path);
    assert.deepEqual(asked, [
      { path: 'scrape', body: { mode: null } },
      { path: 'scrape', body: { mode: 'search' } },
      { path: 'scrape/stop', body: {} },
      { path: 'auto/stop', body: {} },
      { path: 'auto/start', body: { interval: 10800, mode: 'accounts' } },
      { path: 'auto/stop', body: {} },
    ]);
  });

  it('takes only what makes sense', async () => {
    asked.length = 0;
    for (const [path, body] of [['run', { mode: 'config' }], ['schedule', { plan: { hours: 0.01, mode: 'full' } }], ['schedule', {}], ['accounts', { name: '../tokens' }]] as const) assert.equal((await tell(path, body)).statusCode, 400, path);
    assert.equal(asked.length, 0);
    await tell('accounts', { name: 'https://x.com/Ann_1' });
    await tell('accounts', { name: '@Ann_1', remove: true });
    assert.deepEqual(asked, [{ path: 'accounts/add', body: { account: 'Ann_1' } }, { path: 'accounts/remove', body: { account: 'Ann_1' } }]);
  });

  it('keeps groups and settings, sending only what was changed', async () => {
    asked.length = 0;
    for (const [path, body] of [
      ['groups', { name: 'New', accounts: [], isNew: true }],
      ['groups', { name: 'DeFi', accounts: ['@one', 'https://x.com/two', 'one'] }],
      ['groups/schedule', { name: 'DeFi', hours: 3 }],
      ['groups/remove', { name: 'DeFi' }],
      ['run', { mode: 'full', group: 'DeFi' }],
      ['settings', { searches: ['a', 'b'], hours: [8, 23], words: ['mint'] }],
      ['copy', {}],
    ] as const) assert.equal((await tell(path, body)).statusCode, 200, path);
    assert.deepEqual(asked, [
      { path: 'groups', body: { action: 'create', name: 'New', accounts: [] } },
      { path: 'groups', body: { action: 'set_accounts', name: 'DeFi', accounts: ['one', 'two'] } },
      { path: 'groups/schedules', body: { action: 'delete', group: 'DeFi' } },
      { path: 'groups/schedules', body: { group: 'DeFi', interval: 10800, enabled: true } },
      { path: 'groups/schedules/start', body: {} },
      { path: 'groups/schedules', body: { action: 'delete', group: 'DeFi' } },
      { path: 'groups', body: { action: 'delete', name: 'DeFi' } },
      { path: 'scrape', body: { mode: 'accounts', group: 'DeFi' } },
      { path: 'config/import', body: { search_queries: [{ query: 'a', limit: 30 }, { query: 'b', limit: 100 }] } },
      { path: 'smart', body: { active_hours: [8, 23] } },
      { path: 'alerts/config', body: { keywords: ['mint'] } },
      { path: 'backup', body: {} },
    ]);
  });

  it('does not empty a group by making it again, nor take keys or a name it cannot read', async () => {
    asked.length = 0;
    assert.match((await tell('groups', { name: 'DeFi', accounts: [], isNew: true })).json().error, /уже есть/);
    assert.match((await tell('groups', { name: 'DeFi', accounts: ['bad name'] })).json().error, /bad name/);
    for (const body of [{ auth_tokens: ['x'] }, { proxies: [] }, { hours: [23, 8] }, { keepDays: 0 }]) assert.equal((await tell('settings', body)).statusCode, 400);
    assert.equal(asked.length, 0);
    const more = await app.inject('/api/parser/more');
    assert.equal(more.statusCode, 200);
    assert.ok(!more.body.includes('ab12cd34'));
  });

  it('says in words why it did not work', async () => {
    refuse = { path: 'scrape', status: 409, error: 'already_running' };
    const res = await tell('run', { mode: 'full' });
    assert.deepEqual([res.statusCode, res.json().error], [409, 'Парсер уже работает.']);
    refuse = { path: 'status', status: 401, error: 'unauthorized' };
    assert.match((await app.inject('/api/parser')).json().parser.problem, /просит вход/);
    refuse = null;
  });

  it('speaks only to this machine, and not at all when no parser is named', async () => {
    assert.deepEqual(['http://127.0.0.1:5000/x', 'http://example.com:5000', 'https://127.0.0.1', 'file:///c:/a', ''].map(parserAddress), ['http://127.0.0.1:5000', null, null, null, null]);
    const was = config.parserUrl;
    (config as { parserUrl: string }).parserUrl = '';
    assert.equal((await app.inject('/api/parser')).json().parser, null);
    assert.equal((await tell('run', { mode: 'full' })).statusCode, 404);
    (config as { parserUrl: string }).parserUrl = was;
  });
});
