import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildWatchPrompt, parseClock, parseWatched } from '../src/watch';

const said = (more: object) => JSON.stringify({ found: true, start: '1:15', end: '1:41', shows_event: false, speaker: 'hero', quote: 'my dad played', reason: 'Рассказывает о музыке.', ...more });

test('a time is read as it is written in a player, anything else is not a time', () => {
  assert.equal(parseClock('1:15'), 75);
  assert.equal(parseClock('01:02:03.5'), 3723.5);
  assert.equal(parseClock('75:10'), 4510);
  for (const bad of ['75', '1:75', '1:61:00', '', null, 75, 'около 1:15']) assert.equal(parseClock(bad), null);
});

test('a stretch gets a second on each side and stays within the video', () => {
  assert.deepEqual(parseWatched(said({}), 600), { moment: { startS: 74, endS: 102, speaker: 'hero', event: false, quote: 'my dad played', reason: 'Рассказывает о музыке.' } });
  const last = parseWatched(said({ start: '0:00', end: '1:41' }), 101).moment!;
  assert.deepEqual([last.startS, last.endS], [0, 101]);
  const long = parseWatched(said({ end: '9:00' }), 600).moment!;
  assert.equal(long.endS - long.startS, 140);
});

test('times the video does not have are not believed, nor a retelling', () => {
  assert.equal(parseWatched(said({ start: '20:00', end: '20:30' }), 600).moment, null);
  assert.equal(parseWatched(said({ end: '0:10' }), 600).moment, null);
  assert.equal(parseWatched(said({ speaker: 'narrator' }), 600).moment, null);
  assert.notEqual(parseWatched(said({ speaker: 'narrator', shows_event: true }), 600).moment, null);
  assert.deepEqual(parseWatched(said({ found: false, reason: 'Об этом не говорят.' }), 600), { moment: null, note: 'Об этом не говорят.' });
  assert.equal(parseWatched('не JSON', null).moment, null);
});

test('the event itself is asked for first when there was something to see', () => {
  const req = { heroName: 'A', story: 's', counterpart: null, title: null };
  assert.match(buildWatchPrompt({ ...req, action: 'he swings' }), /1\. The event itself.*he swings/);
  assert.doesNotMatch(buildWatchPrompt({ ...req, action: null }), /The event itself as/);
});
