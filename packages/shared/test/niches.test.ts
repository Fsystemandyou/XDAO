import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountNiche } from '../src/accountniche';
import { alreadyPosted } from '../src/alreadyposted';

const niche = (...c: [string, number][]) => accountNiche(c.map(([topic, posts]) => ({ topic, posts }))).name;

test('an account is named after what most of its posts are about', () => {
  assert.equal(niche(['спорт', 8], ['шоу-бизнес', 2]), 'спорт');
  assert.equal(niche(['спорт', 4], ['шоу-бизнес', 4], ['политика', 2]), 'спорт и шоу-бизнес');
  assert.equal(niche(['спорт', 3], ['шоу-бизнес', 3], ['политика', 3], ['тру-крайм', 3]), 'разное');
  assert.equal(niche(['спорт', 11], ['шоу-бизнес', 9]), 'спорт и шоу-бизнес');
  assert.equal(niche(['спорт', 9]), null);
  assert.equal(niche(), null);
});

test('"другое" never becomes a niche', () => {
  assert.equal(niche(['другое', 9], ['спорт', 1]), 'разное');
});

const post = (more: object) => ({ url: 'u', authorHandle: 'a', text: '', postedAt: '2026-12-18T00:00:00Z', views: 10, sameStory: true, own: false, ...more });
const hero = (more: object = {}) => ({ postedAt: null, xCheck: { state: 'found' as const, checkedAt: null, posts: [] }, ...more }) as Parameters<typeof alreadyPosted>[0];

test('only the same story covers a card, and our own post goes first', () => {
  assert.equal(alreadyPosted(hero()), null);
  assert.equal(alreadyPosted(hero({ xCheck: { posts: [post({ sameStory: false }), post({ sameStory: null })] } })), null);
  const other = alreadyPosted(hero({ xCheck: { posts: [post({}), post({ views: 900, authorHandle: 'b' })] } }));
  assert.deepEqual([other?.by, other?.author, other?.count], ['other', 'b', 2]);
  assert.equal(alreadyPosted(hero({ xCheck: { posts: [post({ views: 900 }), post({ own: true })] } }))?.by, 'own');
  assert.equal(alreadyPosted(hero({ postedAt: '2026-12-18T00:00:00Z' }))?.by, 'this');
});
