import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayStarts, growthBars, growthSum, hourStarts, localDate, type GrowthPoint } from '../src/index';

const H = 3_600_000;
const T0 = Date.parse('2026-12-20T00:00:00Z');
const at = (h: number) => T0 + h * H;
const pt = (postId: string, h: number, views: number | null, likes: number | null = null): GrowthPoint => ({ postId, at: at(h), views, likes });
const starts = [at(0), at(1), at(2), at(3)];

test('a post out inside the window: all it has is growth', () => {
  const bars = growthBars([pt('a', 0.5, 100, 10), pt('a', 1.5, 250, 12)], new Map([['a', at(0.2)]]), starts);
  assert.deepEqual(bars.map((b) => [b.views, b.likes, b.posts]), [[100, 10, 1], [150, 2, 0], [null, null, 0], [null, null, 0]]);
});

test('an older post starts from its last reading before the window', () => {
  const bars = growthBars([pt('a', -5, 1000), pt('a', -1, 1200), pt('a', 0.5, 1300), pt('a', 2.5, 1600)], new Map([['a', at(-20)]]), starts);
  assert.deepEqual(bars.map((b) => b.views), [100, null, 300, null]);
  // The gain after an hour without readings covers two hours.
  assert.equal(bars[2]!.span, 2);
  // Without any reading before, the first one is only where it stood.
  const none = growthBars([pt('b', 0.5, 5000), pt('b', 1.5, 5100)], new Map([['b', at(-20)]]), starts);
  assert.deepEqual(none.map((b) => b.views), [0, 100, null, null]);
});

test('counts that fall back do not make growth negative; posts add up', () => {
  const bars = growthBars([pt('a', 0.5, 100), pt('a', 1.2, 90), pt('a', 1.8, 120), pt('b', 1.5, 40, 4)], new Map([['a', at(0.1)], ['b', at(1.1)]]), starts);
  assert.deepEqual(bars.map((b) => b.views), [100, 60, null, null]);
  assert.deepEqual(bars.map((b) => b.likes), [0, 4, null, null]);
  assert.deepEqual(bars.map((b) => b.posts), [1, 1, 0, 0]);
  const sum = growthSum(bars, 'views');
  assert.equal(sum.total, 160);
  assert.equal(sum.best?.views, 100);
  assert.equal(sum.measured, 2);
  assert.deepEqual(growthSum([], 'likes'), { total: null, best: null, measured: 0 });
});

test('the periods: 24 hours, and days since it was added in the time zone', () => {
  const h = hourStarts(new Date('2026-12-21T15:40:00Z'));
  assert.equal(h.length, 24);
  assert.equal(new Date(h.at(-1)!).toISOString(), '2026-12-21T15:00:00.000Z');
  assert.equal(new Date(h[0]!).toISOString(), '2026-12-20T16:00:00.000Z');
  const d = dayStarts(new Date('2026-12-18T22:30:00Z'), new Date('2026-12-21T15:00:00Z'), 'Europe/Warsaw');
  // 18.12 22:30 UTC is already the 18th, 23:30 in Warsaw.
  assert.deepEqual(d.map((x) => localDate(x, 'Europe/Warsaw')), ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']);
  assert.equal(new Date(d[0]!).toISOString(), '2026-12-17T23:00:00.000Z');
  assert.equal(dayStarts(new Date('2026-12-21T10:00:00Z'), new Date('2026-12-21T15:00:00Z'), 'Europe/Warsaw').length, 1);
});
