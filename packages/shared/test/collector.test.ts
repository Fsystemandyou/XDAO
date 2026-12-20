import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectorAdvice, collectorLine, collectorState, collectorTrouble, sourceOf, type Delivery } from '../src/collector';

const NOW = Date.parse('2026-12-19T22:00:00Z');
const rule = { maxAgeDays: 3, minViews: 1000 };
const file = (minutesAgo: number, more: Partial<Delivery> = {}): Delivery => ({
  name: 'some_name_20261219_134224_467033.json',
  receivedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
  broken: null,
  posts: 10,
  created: 2,
  measured: 5,
  filtered: 5,
  filteredOld: 4,
  ...more,
});

test('the source is read from the name of the file', () => {
  assert.equal(sourceOf('2026-12-19T21-42-28-846Z-some_name_20261219_134224_467033.json'), '@some_name');
  assert.equal(sourceOf('tail__20261218_161851.json'), '@tail_');
  assert.equal(sourceOf('trend_bitcoin_20261219_125003_330040.json'), 'поиск: bitcoin');
  assert.equal(sourceOf('competitor_nike_20261219_125003.json'), '@nike');
  assert.equal(sourceOf('feed_result.json'), 'feed_result');
});

test('files one after another are one go, a long pause ends it', () => {
  const c = collectorState([file(200), file(50), file(5), file(20 * 60), file(30 * 60)], rule, NOW);
  assert.equal(c.run?.files, 2);
  assert.deepEqual([c.run?.posts, c.run?.created, c.run?.remeasured, c.run?.filtered, c.run?.old, c.run?.few], [20, 4, 6, 10, 8, 2]);
  assert.equal(c.day.files, 4);
  assert.equal(c.sources[0]?.files, 5);
  assert.equal(collectorTrouble(c, NOW), null);
});

test('reasons are not told while some files came before they were counted', () => {
  const c = collectorState([file(5), file(10, { filteredOld: null })], rule, NOW);
  assert.deepEqual([c.run?.filtered, c.run?.old, c.run?.few], [10, null, null]);
});

test('searches that bring old posts are named, and the accounts are not blamed with them', () => {
  const search = (word: string, posts: number) => file(6, { name: `trend_${word}_20261219_125003_330040.json`, posts, created: 0, measured: 0, filtered: posts, filteredOld: posts });
  const c = collectorState([search('NFT', 40), search('bitcoin', 50), file(5, { posts: 20, created: 1, measured: 3, filtered: 17, filteredOld: 0 })], rule, NOW);
  assert.equal(collectorTrouble(c, NOW), 'partly');
  assert.equal(collectorLine(c, NOW), 'аккаунты в порядке, а поиски приносят старое, больше 3 суток: не взято 90 из 90');
  assert.deepEqual(collectorAdvice(c), ['2 поиска (bitcoin, NFT): выключите или берите оттуда только посты не старше 3 суток.']);
  // Without the accounts it is trouble of the whole collector.
  const bad = collectorState([search('NFT', 40)], rule, NOW);
  assert.equal(collectorTrouble(bad, NOW), 'empty');
  assert.match(collectorLine(bad, NOW), /^поиски приносят старое/);
  // Young posts of accounts with few views are no trouble at all.
  assert.equal(collectorTrouble(collectorState([file(5, { posts: 40, created: 1, measured: 1, filtered: 39, filteredOld: 0 })], rule, NOW), NOW), null);
});

test('silence, broken files and useless posts are trouble', () => {
  const of = (...files: Delivery[]) => collectorTrouble(collectorState(files, rule, NOW), NOW);
  assert.equal(of(), 'never');
  assert.equal(of(file(13 * 60)), 'silent');
  assert.equal(of(file(9 * 60)), null);
  assert.equal(of(file(5, { broken: 'нет' })), 'broken');
  assert.equal(of(file(5, { posts: 76, created: 0, measured: 0, filtered: 76, filteredOld: 76 })), 'empty');
  assert.equal(of(file(5, { posts: 2, created: 0, measured: 0, filtered: 2 })), null);
});
