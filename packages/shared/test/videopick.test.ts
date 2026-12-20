import assert from 'node:assert/strict';
import { it } from 'node:test';
import { foreignTitle, parseVideoPick, recordedFrom, recordSource } from '../src/index';

it('knows a title in another alphabet, and lets foreign names and signs be', () => {
  assert.equal(foreignTitle('कुंडली भाग्य सीरियल से मशहूर हुई अभिनेत्री kundali'), true);
  assert.equal(foreignTitle('Interview with Sıla Şahin about her family - Эхо'), false);
  assert.equal(foreignTitle('François Hollande: 2014 interview (HD)'), false);
  assert.equal(foreignTitle('2012 !!!'), false);
});
it('takes the note for the editor from the picked videos', () => {
  const videos = [{ youtubeId: 'aaaaaaaaaaa', title: 'A', channel: null, durationS: 60, views: 5 }];
  assert.equal(parseVideoPick({ videos: [{ id: 'aaaaaaaaaaa', why: ' Сам герой,  "mile high club" ' }, { id: 'bbbbbbbbbbb', why: 'x' }] }, videos, 4)[0]!.why, 'Сам герой, "mile high club"');
});
it('keeps in the name of a recording which video it was taken from', () => {
  const id = `file:215-1760000000000${recordedFrom('dQw4w9WgXcQ', 75.6)}.video`;
  assert.deepEqual(recordSource(id), { youtubeId: 'dQw4w9WgXcQ', startS: 75 });
  assert.equal(recordSource('file:215-1760000000000.video'), null);
  assert.equal(recordSource('dQw4w9WgXcQ'), null);
  assert.equal(recordedFrom('../evil', 1), '');
});
