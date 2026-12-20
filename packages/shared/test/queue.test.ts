import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { publishQueue, type PostDraft } from '../src/index';

const now = new Date('2026-12-17T12:00:00Z');
let id = 0;
function draft(threadId: number, tempo: number | null, hero: object = {}, rest: object = {}): PostDraft {
  return {
    threadId,
    hidden: false,
    plot: null,
    createdAt: now.toISOString(),
    topic: { url: 'https://x.com/a/status/1', author: 'a', views: 500_000, tempoPerHour: tempo, gain: null, measuredAt: '2026-12-17T11:00:00Z' },
    hero: { id: ++id, postText: 'text', postedAt: null, checked: true, remarks: [], job: null, clip: { file: { state: 'ready' } }, xCheck: { state: 'clear', checkedAt: null, posts: [] }, ...hero },
    ...rest,
  } as unknown as PostDraft;
}
const tempos = (list: PostDraft[]) => list.map((p) => p.topic!.tempoPerHour);

describe('what to publish today', () => {
  it('puts the fastest topic first and what is already on X last', () => {
    const q = publishQueue([draft(1, 2000), draft(2, 9000), draft(3, 20_000, { xCheck: { state: 'found', checkedAt: null, posts: [] } })], 100_000, now);
    assert.deepEqual(tempos(q.ready), [9000, 2000, 20_000]);
  });

  it('keeps apart what is not checked or has remarks', () => {
    const q = publishQueue([draft(1, 2000), draft(2, 3000, { checked: false }), draft(3, 4000, { remarks: [{ phrase: 'x', kind: 'unsure', note: '' }] })], 100_000, now);
    assert.deepEqual([tempos(q.ready), tempos(q.almost)], [[2000], [4000, 3000]]);
  });

  it('leaves out what cannot or need not be published', () => {
    const out = [
      draft(1, 5000, { postedAt: now.toISOString() }),
      draft(2, 5000, {}, { hidden: true }),
      draft(3, 5000, { clip: null }),
      draft(4, 5000, { clip: { file: { state: 'error' } } }),
      draft(5, 5000, { postText: null }),
      draft(6, 5000, { job: { kind: 'edit', state: 'running' } }),
      // The topic has stopped, was never measured twice, is unknown, or the count is old.
      draft(7, 999),
      draft(8, null),
      draft(9, 5000, {}, { topic: null }),
      draft(10, 5000, {}, { topic: { url: '', author: 'a', views: 1, tempoPerHour: 5000, gain: null, measuredAt: '2026-12-17T05:00:00Z' } }),
    ];
    const q = publishQueue(out, 100_000, now);
    assert.deepEqual([q.ready, q.almost], [[], []]);
    // Ready in everything but the topic: kept for a day without anything better.
    assert.deepEqual(q.still.map((p) => p.threadId), [7, 8, 9, 10]);
  });

  it('gives at most two posts of a thread and five in all', () => {
    const q = publishQueue([1, 1, 1, 2, 2, 3, 4, 5].map((t) => draft(t, 10_000 - t)), 100_000, now);
    assert.deepEqual(q.ready.map((p) => p.threadId), [1, 1, 2, 2, 3]);
    // The rest is not lost: a post somebody is publishing leaves the list only when it is done.
    assert.deepEqual(q.still.map((p) => p.threadId).sort(), [1, 4, 5]);
  });
});
