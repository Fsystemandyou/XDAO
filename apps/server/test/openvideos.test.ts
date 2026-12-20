import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openVideos } from '../src/threads/results';

const found = (id: string) => ({ youtubeId: id, title: `t ${id}`, channel: 'ch', durationS: 300, views: 1000, why: null });
const tried = (id: string, closed: boolean) => ({ youtubeId: id, title: `t ${id}`, channel: 'ch', closed });

test('the card lists the picked videos nobody has found unfit', () => {
  assert.deepEqual(openVideos([found('a'), found('b'), found('c')], [tried('b', false)]).map((v) => v.youtubeId), ['a', 'c']);
  assert.deepEqual(openVideos(null, []), []);
});

test('a video that was not given to the server stays on the list, and an older refusal does not bring back one that was read later', () => {
  assert.deepEqual(openVideos(null, [tried('a', true), tried('b', true), tried('b', false)]), [{ youtubeId: 'a', title: 't a', channel: 'ch', durationS: null, views: null, why: null, moment: null, unfit: null }]);
  // What the search knew about the video is not lost to the poorer row.
  assert.equal(openVideos([found('a')], [tried('a', true)])[0]!.durationS, 300);
});

test('the search of the web gives no length and no views', () => {
  const web = { youtubeId: 'w', title: 'w', why: 'говорит сам герой' } as never;
  assert.deepEqual(openVideos([web], []), [{ youtubeId: 'w', title: 'w', channel: null, durationS: null, views: null, why: 'говорит сам герой', moment: null, unfit: null }]);
});
