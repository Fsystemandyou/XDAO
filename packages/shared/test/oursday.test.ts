import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayOf, dayStartIn, dayWord, oursCounts, oursDaySum, oursFound, oursOrdered, postsBetween, yesterdayStartIn, type AccountPost, type Grown, type OwnAccount, type OwnDay } from '../src/index';

const g = (now: number | null): Grown => ({ now, gain: now, hours: 24 });

function post(postedAt: string, views: number | null, likes: number | null = null): AccountPost {
  return {
    postId: postedAt,
    url: '',
    text: '',
    postedAt,
    media: null,
    videoS: null,
    measuredAt: null,
    measures: { views: g(views), likes: g(likes), reposts: g(null), replies: g(null), quotes: g(null), bookmarks: g(null) },
    tempoPerHour: null,
    spark: [],
    times: null,
    verdict: 'unknown',
    analysis: null,
    rising: null,
    from: null,
  };
}

const none: OwnDay = { posts: 0, at: [], totals: { views: null, likes: null, reposts: null, replies: null, quotes: null, bookmarks: null }, best: null, reposts: 0, repostOf: [] };

function account(id: number, over: Partial<OwnAccount> = {}): OwnAccount {
  return {
    id,
    handle: `acc${id}`,
    name: null,
    avatarUrl: null,
    niche: null,
    state: 'active',
    trouble: null,
    addedAt: '2026-12-01T00:00:00Z',
    readAt: null,
    lastPostAt: null,
    followers: { now: null, day: null, week: null, month: null, spark: [] },
    posts: { week: 0, month: 0 },
    usualViews: null,
    totals: { views: g(null), likes: g(null), reposts: g(null), replies: g(null), quotes: g(null), bookmarks: g(null) },
    best: null,
    today: none,
    yesterday: 0,
    ...over,
  };
}

const day = (posts: number, views: number | null): OwnDay => ({ ...none, posts, totals: { ...none.totals, views } });

test('the day starts at midnight of the time zone, summer and winter', () => {
  assert.equal(dayStartIn(new Date('2026-12-21T16:00:00Z'), 'Europe/Warsaw').toISOString(), '2026-12-20T23:00:00.000Z');
  assert.equal(dayStartIn(new Date('2026-07-01T21:30:00Z'), 'Europe/Warsaw').toISOString(), '2026-06-30T22:00:00.000Z');
  // 23:30 UTC is already the next day in Warsaw.
  assert.equal(dayStartIn(new Date('2026-12-21T23:30:00Z'), 'Europe/Warsaw').toISOString(), '2026-12-21T23:00:00.000Z');
  assert.equal(dayStartIn(new Date('2026-12-21T16:00:00Z'), 'UTC').toISOString(), '2026-12-21T00:00:00.000Z');
  // The day the clocks go forward: midnight was still winter time.
  assert.equal(dayStartIn(new Date('2026-03-29T12:00:00Z'), 'Europe/Warsaw').toISOString(), '2026-03-28T23:00:00.000Z');
});

test('what was posted since midnight is added up, older posts are not', () => {
  const from = new Date('2026-12-20T23:00:00Z');
  const d = dayOf([post('2026-12-21T14:00:00Z', 900, 10), post('2026-12-21T08:00:00Z', 100), post('2026-12-20T22:59:00Z', 50_000, 500)], from);
  assert.equal(d.posts, 2);
  assert.deepEqual(d.at, ['2026-12-21T08:00:00Z', '2026-12-21T14:00:00Z']);
  assert.equal(d.totals.views, 1000);
  assert.equal(d.totals.likes, 10);
  assert.equal(d.totals.reposts, null);
  assert.equal(d.best, 900);
  assert.deepEqual(dayOf([], from), none);
  const r = dayOf([], from, [
    { at: '2026-12-21T09:00:00Z', of: 'samplefriend' },
    { at: '2026-12-21T15:00:00Z', of: 'otherfriend' },
    { at: '2026-12-21T16:00:00Z', of: 'samplefriend' },
    { at: '2026-12-21T17:00:00Z', of: null },
    { at: '2026-12-20T20:00:00Z', of: 'old' },
  ]);
  assert.deepEqual([r.posts, r.reposts, r.repostOf], [0, 4, ['samplefriend', 'otherfriend']]);
});

test('filters: posted, skipped, quiet, broken and the search', () => {
  const list = [
    account(1, { today: day(2, 500) }),
    account(2),
    account(3, { state: 'quiet' }),
    account(4, { state: 'missing' }),
    account(5, { state: 'new' }),
    account(6, { trouble: 'нет ответа', today: day(1, 10), yesterday: 3 }),
    // Added today: it had no yesterday to skip.
    account(7, { yesterday: null }),
  ];
  assert.deepEqual(oursCounts(list), { all: 7, posted: 2, postedYesterday: 1, skipped: 3, skippedYesterday: 3, quiet: 1, broken: 2 });
  assert.ok(oursFound(account(7, { handle: 'PaperCraftsDemo' }), '@paperc'));
  assert.ok(oursFound(account(8, { name: 'Мира' }), 'мир'));
  assert.ok(!oursFound(account(9), 'zzz'));
  assert.ok(oursFound(account(9), '  '));
});

test('orders: the unknown go last, the longest silent first', () => {
  const a = account(1, { lastPostAt: '2026-12-21T10:00:00Z', today: day(1, 300), followers: { now: 50, day: 5, week: null, month: null, spark: [] } });
  const b = account(2, { lastPostAt: '2026-12-18T10:00:00Z', followers: { now: 900, day: null, week: null, month: null, spark: [] } });
  const c = account(3, { lastPostAt: null });
  const d = account(4, { lastPostAt: '2026-12-21T12:00:00Z', today: day(1, 900), handle: 'Aaa' });
  const ids = (order: Parameters<typeof oursOrdered>[1]) => oursOrdered([a, b, c, d], order).map((x) => x.id);
  assert.deepEqual(ids('added'), [1, 2, 3, 4]);
  assert.deepEqual(ids('last'), [4, 1, 2, 3]);
  assert.deepEqual(ids('oldest'), [3, 2, 1, 4]);
  assert.deepEqual(ids('today'), [4, 1, 2, 3]);
  assert.deepEqual(ids('todayViews'), [4, 1, 2, 3]);
  assert.deepEqual(ids('followers'), [2, 1, 3, 4]);
  assert.deepEqual(ids('followersDay'), [1, 2, 3, 4]);
  assert.deepEqual(ids('name'), [4, 1, 2, 3]);
});

test('the day of all accounts together', () => {
  const s = oursDaySum([account(1, { today: day(2, 500) }), account(2, { today: { ...none, reposts: 3 } }), account(3, { state: 'closed' }), account(4, { today: day(1, null) })]);
  assert.deepEqual({ ...s, totals: s.totals.views }, { accounts: 4, readable: 3, posted: 2, skipped: 1, posts: 3, reposts: 3, totals: 500 });
});

test('yesterday is midnight to midnight of the time zone', () => {
  const today = new Date('2026-12-21T23:00:00Z');
  const from = yesterdayStartIn(today, 'Europe/Warsaw');
  assert.equal(from.toISOString(), '2026-12-20T23:00:00.000Z');
  const posts = [post('2026-12-20T22:59:00Z', 1), post('2026-12-20T23:00:00Z', 1), post('2026-12-21T22:59:59Z', 1), post('2026-12-21T23:00:00Z', 1)];
  assert.equal(postsBetween(posts, from, today), 2);
  // The day the clocks go forward is 23 hours long.
  assert.equal(yesterdayStartIn(new Date('2026-03-29T22:00:00Z'), 'Europe/Warsaw').toISOString(), '2026-03-28T23:00:00.000Z');
});

test('today, yesterday or earlier', () => {
  const from = '2026-12-20T23:00:00.000Z';
  assert.equal(dayWord('2026-12-21T05:00:00Z', from), 'today');
  assert.equal(dayWord('2026-12-20T05:00:00Z', from), 'yesterday');
  assert.equal(dayWord('2026-12-19T22:00:00Z', from), null);
});
