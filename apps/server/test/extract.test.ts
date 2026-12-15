import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { postTimeFromId } from '../src/collector/extract';

describe('time of a post read from its id', () => {
  it('matches what X showed on the live page on 15.12.2026', () => {
    // The feed was read at 10:06:40 UTC; X showed "13h" and "11h" next to these two posts.
    const readAt = Date.parse('2026-12-15T10:06:40Z');
    const hoursAgo = (id: string) => (readAt - postTimeFromId(id)!) / 3_600_000;
    assert.equal(Math.floor(hoursAgo('2132570150004281798')), 13);
    assert.equal(Math.floor(hoursAgo('2132606245517619642')), 11);
    assert.equal(new Date(postTimeFromId('2132570150004281798')!).toISOString(), '2026-12-14T20:15:19.655Z');
  });

  it('gives nothing for ids that carry no time', () => {
    assert.equal(postTimeFromId('12345'), null);
    assert.equal(postTimeFromId('abc'), null);
    assert.equal(postTimeFromId(''), null);
  });
});
