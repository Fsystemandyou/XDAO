import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NO_TOPIC, postsOf, postsOrdered, postsThreads, postsTopics, type PostDraft } from '../src/index';

let id = 0;
function draft(threadId: number, category: string | null, createdAt = '2026-12-22T10:00:00Z', views: number | null = null): PostDraft {
  return {
    threadId,
    hidden: false,
    plot: null,
    createdAt,
    category: category ? { slug: category, name: category === 'show' ? 'Шоу-бизнес' : 'Спорт', tone: 'cool' } : null,
    topic: null,
    own: null,
    hero: { id: ++id, views },
  } as unknown as PostDraft;
}
const views = (p: PostDraft) => (p.hero as unknown as { views: number | null }).views;

describe('posts: topics and threads', () => {
  const posts = [draft(67, 'show'), draft(67, 'show'), draft(61, 'sport'), draft(70, null), draft(70, 'show')];

  it('counts topics, the most frequent first and the posts without one at the end', () => {
    assert.deepEqual(
      postsTopics(posts).map((t) => [t.slug, t.count]),
      [['show', 3], ['sport', 1], [NO_TOPIC, 1]],
    );
    assert.equal(postsTopics(posts).at(-1)!.name, 'без темы');
  });

  it('lists threads, the fullest first, then the newest', () => {
    assert.deepEqual(postsThreads(posts), [{ id: 70, count: 2 }, { id: 67, count: 2 }, { id: 61, count: 1 }]);
  });

  it('filters by topic, by thread and by both', () => {
    assert.equal(posts.filter((p) => postsOf(p, { topic: 'show', thread: null })).length, 3);
    assert.equal(posts.filter((p) => postsOf(p, { topic: NO_TOPIC, thread: null })).length, 1);
    assert.equal(posts.filter((p) => postsOf(p, { topic: null, thread: 67 })).length, 2);
    assert.equal(posts.filter((p) => postsOf(p, { topic: 'show', thread: 70 })).length, 1);
    assert.equal(posts.filter((p) => postsOf(p, { topic: null, thread: null })).length, 5);
  });
});

describe('posts: order', () => {
  const a = draft(1, null, '2026-12-22T08:00:00Z', 500);
  const b = draft(1, null, '2026-12-22T12:00:00Z', null);
  const c = draft(1, null, '2026-12-22T10:00:00Z', 900);
  const d = draft(1, null, '2026-12-22T09:00:00Z', 500);
  const list = [a, b, c, d];

  it('keeps the order of the list for "work"', () => {
    assert.deepEqual(postsOrdered(list, 'work', views), list);
  });

  it('puts the newest first', () => {
    assert.deepEqual(postsOrdered(list, 'new', views), [b, c, d, a]);
  });

  it('puts the largest number first, keeps equal ones in place and the unknown at the end', () => {
    assert.deepEqual(postsOrdered(list, 'views', views), [c, a, d, b]);
  });

  it('does not change the list it was given', () => {
    postsOrdered(list, 'new', views);
    assert.deepEqual(list, [a, b, c, d]);
  });
});
