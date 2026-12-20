import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { repeatNote } from '../src/threads/leads';

describe('what the journal says of a person the niche has just written about', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const plain = (s: string) => s.replace(/\s/g, ' ');
  it('names the author, the views and the days', () => {
    assert.equal(plain(repeatNote('Megyn Kelly', { key: 'megyn kelly', author: 'someone', postedAt: new Date('2026-11-19T12:00:00Z'), views: 944_104 }, now)), 'Megyn Kelly: залёт в нише @someone · 944 104 · 29 дн. назад');
  });
  it('does not call a small post a hit, and does not make up views', () => {
    assert.equal(plain(repeatNote('Terry Crews', { key: 'terry crews', author: 'a', postedAt: new Date('2026-12-14T12:00:00Z'), views: 62_868 }, now)), 'Terry Crews: недавно постили @a · 62 868 · 4 дн. назад');
    assert.equal(repeatNote('Terry Crews', { key: 'terry crews', author: 'a', postedAt: new Date('2026-12-18T09:00:00Z'), views: null }, now), 'Terry Crews: недавно постили @a · сегодня');
  });
});
