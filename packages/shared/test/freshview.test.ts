import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshOfTopic, freshOrdered, freshTopics, hourGroups, NO_TOPIC, type FreshCard } from '../src/index';

function card(postId: string, postedAt: string, receivedAt: string, views: number | null, topic: string | null = null): FreshCard {
  return {
    postId,
    url: '',
    author: 'a',
    text: '',
    retelling: null,
    postedAt,
    media: null,
    views,
    measuredAt: receivedAt,
    hitAt: null,
    tempoPerHour: null,
    gain: null,
    spark: [],
    timesUsual: null,
    hero: null,
    category: topic ? { slug: topic, name: topic.toUpperCase(), tone: 'cool' } : null,
    authorNiche: null,
    posted: null,
    repeats: 0,
    continuations: 0,
    bestContinuationViews: null,
    story: null,
    canContinue: true,
    blockedReason: null,
    receivedAt,
    state: 'low',
  };
}

const rows = [
  { card: card('1', '2026-12-21T10:00:00Z', '2026-12-21T17:05:00Z', 2000, 'tech') },
  { card: card('2', '2026-12-21T16:30:00Z', '2026-12-21T17:40:00Z', 9000, 'police') },
  { card: card('3', '2026-12-20T22:10:00Z', '2026-12-21T16:20:00Z', 128000, 'police') },
  { card: card('4', '2026-12-21T13:00:00Z', '2026-12-21T16:50:00Z', null) },
];
const ids = (list: { card: FreshCard }[]) => list.map((r) => r.card.postId);

test('the new posts in the order of time and of views', () => {
  assert.deepEqual(ids(freshOrdered(rows, 'received')), ['2', '1', '4', '3']);
  assert.deepEqual(ids(freshOrdered(rows, 'posted')), ['2', '4', '1', '3']);
  assert.deepEqual(ids(freshOrdered(rows, 'postedOld')), ['3', '1', '4', '2']);
  assert.deepEqual(ids(freshOrdered(rows, 'views')), ['3', '2', '1', '4']);
});

test('topics with their counts, the posts without one last', () => {
  const topics = freshTopics(rows.map((r) => r.card));
  assert.deepEqual(topics.map((t) => [t.slug, t.count]), [['police', 2], ['tech', 1], [NO_TOPIC, 1]]);
  assert.deepEqual(rows.filter((r) => freshOfTopic(r.card, 'police')).map((r) => r.card.postId), ['2', '3']);
  assert.deepEqual(rows.filter((r) => freshOfTopic(r.card, NO_TOPIC)).map((r) => r.card.postId), ['4']);
  assert.equal(rows.filter((r) => freshOfTopic(r.card, null)).length, 4);
});

test('the list is cut into hours of the time zone', () => {
  const now = new Date('2026-12-21T17:50:00Z');
  const groups = hourGroups(freshOrdered(rows, 'posted'), (r) => r.card.postedAt, now, 'Europe/Warsaw');
  assert.deepEqual(
    groups.map((g) => [g.label, ids(g.rows)]),
    [
      ['сегодня, 17:00–18:00', ['2']],
      ['сегодня, 14:00–15:00', ['4']],
      ['сегодня, 11:00–12:00', ['1']],
      ['вчера, 23:00–00:00', ['3']],
    ],
  );
  const utc = hourGroups(freshOrdered(rows, 'postedOld'), (r) => r.card.postedAt, now, 'UTC');
  assert.equal(utc[0]!.label, 'вчера, 22:00–23:00');
  assert.equal(hourGroups([{ at: '2026-12-18T09:15:00Z' }], (r) => r.at, now, 'UTC')[0]!.label, '18.12, 09:00–10:00');
});
