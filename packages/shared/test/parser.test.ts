import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { maskKeys, parserHandle, parserLines, parserTime, readParser, readParserMore, readParserPosts, searchesFor } from '../src/index';

const key = 'ab12cd34'.repeat(5);
const answers = {
  status: {
    running: { mode: 'accounts', started: '2026-12-20 07:24:55', accounts: ['one'] },
    last_jobs: [{ mode: 'full', status: 'done', finished: '2026-12-20 06:35:58', output: `token ${key}` }],
    auto: { interval: 10800, mode: null, next_run_at: '2026-12-20 10:47:05' },
  },
  progress: { total: 31, done: 23, current: '@one', eta_sec: 190, cooldown: false },
  accounts: ['One', 'two', 5, 'bad name'],
  stats: { accounts: [{ name: 'one', total: 105, new: 2, streak: 3, last: '2026-12-20 07:25:44' }] },
  logs: { lines: [`#1 ...de5f15 -> pattern`, `key ${key}`, 7] },
};

describe('the parser in the panel', () => {
  it('reads what it is doing, its schedule and its accounts', () => {
    const p = readParser(answers);
    assert.deepEqual([p.running?.mode, p.running?.done, p.running?.total, p.running?.etaS], ['accounts', 23, 31, 190]);
    assert.deepEqual([p.auto?.mode, p.auto?.everyH, p.last?.status], ['full', 3, 'done']);
    assert.deepEqual(p.accounts.map((a) => [a.name, a.total, a.empty]), [['One', 105, 3], ['two', null, 0]]);
  });

  it('does not show the count of the run before', () => {
    const left = { ...answers.progress, started: '2026-12-20 06:24:12' };
    assert.deepEqual([readParser({ ...answers, progress: left }).running?.done, readParser({ ...answers, progress: left }).running?.current], [0, null]);
    assert.equal(readParser({ ...answers, progress: { ...left, started: '2026-12-20 07:24:56' } }).running?.done, 23);
  });

  it('lets no account key through, whole or its tail', () => {
    const seen = JSON.stringify(readParser(answers));
    assert.ok(!seen.includes('ab12cd34') && !seen.includes('de5f15'));
    assert.equal(maskKeys('post 2134665844722458896 of @one'), 'post 2134665844722458896 of @one');
  });

  it('says how long a running parser has been silent', () => {
    const logs = { lines: ['2026-12-20 07:42:54,616 [INFO] done', '   a line of its own'] };
    const now = new Date(2026, 11, 20, 7, 55, 0).getTime();
    assert.equal(readParser({ ...answers, logs }, now).silentMin, 12);
    assert.equal(readParser({ ...answers, status: {}, logs }, now).silentMin, null);
  });

  it('takes from its settings only what is named, never the keys', () => {
    const config = { auth_tokens: [key], proxies: ['http://u:secret@host'], telegram: { bot_token: 'secret' }, groups: { DeFi: ['one'], Old: [] }, search_queries: [{ query: 'a', limit: 30, lang: 'en' }], trend_queries: ['b'], smart: { active_hours: [8, 23] }, alerts: { enabled: true, keywords: ['mint'] } };
    const m = readParserMore({ config, schedules: { schedules: { DeFi: { interval: 7200 }, Old: { interval: 3600 } }, running: { Old: true } }, alerts: {}, days: { days: [{ date: '2026-12-20', count: 5 }, { date: 'x' }] }, files: [{ file: 'old', modified: '2026-12-19 10:00' }, { file: 'new', modified: '2026-12-20 10:00' }], copies: [], health: {}, delivery: null });
    assert.ok(!/secret|ab12cd34/.test(JSON.stringify(m)));
    assert.deepEqual(m.groups.map((g) => [g.name, g.everyH, g.asleep]), [['DeFi', 2, true], ['Old', 1, false]]);
    assert.deepEqual([m.settings.searches, m.settings.hours, m.days.length, m.files[0]!.name], [['a'], [8, 23], 1, 'new']);
    assert.deepEqual(searchesFor(['a', 'c'], config), [{ query: 'a', limit: 30, lang: 'en' }, { query: 'c', limit: 100 }]);
    assert.deepEqual(parserLines(' a \n\nb\na'), ['a', 'b']);
  });

  it('links only to posts in X', () => {
    const { posts } = readParserPosts({ posts: [{ url: 'https://x.com/a/status/1', views: 5, date: 'Fri Dec 04 17:58:27 +0000 2026' }, { url: 'javascript:alert(1)', views: null }] });
    assert.deepEqual(posts.map((p) => [p.url, p.views, p.at]), [['https://x.com/a/status/1', 5, '2026-12-04T17:58:27.000Z'], [null, 0, null]]);
  });

  it('bears answers that make no sense', () => {
    assert.deepEqual(readParser({ status: null, progress: 'x', accounts: {}, stats: 1, logs: [] }), { problem: null, running: null, last: null, auto: null, accounts: [], log: [], silentMin: null, keys: [], runs: [], groups: [] });
    assert.equal(parserTime('yesterday'), null);
    assert.equal(parserTime('2026-12-20 07:24:55'), new Date(2026, 11, 20, 7, 24, 55).toISOString());
  });

  it('takes a name, @name or a link, and nothing else', () => {
    assert.deepEqual(['@Ann_1', 'https://x.com/ann/status/12', ' ann ', 'ann lee', '../config', ''].map(parserHandle), ['Ann_1', 'ann', 'ann', null, null, null]);
  });
});
