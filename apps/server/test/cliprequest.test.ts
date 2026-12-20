import assert from 'node:assert/strict';
import { it } from 'node:test';
import { clipRequest } from '../src/clips/request';

it('«Найти клип» without a link is a search, however the empty request looks', () => {
  for (const body of [undefined, null, '', {}]) assert.equal(clipRequest(body), 'find');
});
it('a link is taken with its times, and a broken one is said to be broken', () => {
  const own = { url: 'https://youtu.be/abcdefghijk', startS: 75, endS: null };
  assert.deepEqual(clipRequest(own), own);
  assert.equal(clipRequest({ url: '', startS: null, endS: null }), 'bad');
  assert.equal(clipRequest({ startS: 1, endS: 5 }), 'bad');
});
