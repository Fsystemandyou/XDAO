import assert from 'node:assert/strict';
import { test } from 'node:test';
import { englishApply, englishAsk, notEnglish, type HookText, type OnVideo } from '../src/index';

const hook: HookText = { mode: 'tracker', seconds: 5, tone: 'cyan', title: 'FACE SCAN', badge: 'СЕТКА ЛИЦА', status: 'ЛИЦО НАЙДЕНО', tags: ['LIVE', 'ГОЛОС'], rows: [{ key: 'ЛИЦ', value: '1' }], words: '' };
const video = (): OnVideo => ({
  title: 'Вот это поворот',
  hook,
  labels: ['FACE 01', 'ВОДИТЕЛЬ'],
  segments: [
    { startS: 0, endS: 2, text: 'Привет всем', words: [{ at: 0, to: 1, text: 'Привет' }, { at: 1, to: 2, text: 'всем' }] },
    { startS: 2, endS: 3, text: 'OK' },
  ],
});

test('only text that is not English is asked about, and English speech is left alone', () => {
  assert.equal(notEnglish('FACE MESH · 93%'), false);
  assert.equal(notEnglish('Ça va, señor'), false);
  assert.equal(notEnglish('ЛИЦО'), true);
  assert.equal(notEnglish('顔'), true);
  const ask = englishAsk(video(), 'ru')!;
  // Title, badge, status, one tag, one key, one label, and both lines of Russian speech.
  assert.equal(ask.count, 8);
  assert.equal(englishAsk(video(), null)!.count, 7);
  assert.equal(englishAsk({ title: 'WOW', hook: null, labels: ['FACE 01'], segments: [{ startS: 0, endS: 1, text: 'hello' }] }, 'en'), null);
});

test('the translations go back to their places, upper case where a device speaks, and nothing else changes', () => {
  const v = video();
  const lines = ['What a twist', 'face mesh', 'FACE FOUND', 'VOICE', 'FACES', 'DRIVER', 'Hi everyone', 'OK'];
  const got = englishApply(v, 'ru', JSON.stringify({ lines }));
  assert.equal(typeof got, 'object');
  const o = got as OnVideo;
  assert.equal(o.title, 'What a twist');
  assert.deepEqual([o.hook!.title, o.hook!.badge, o.hook!.status, o.hook!.tags, o.hook!.rows[0]], ['FACE SCAN', 'FACE MESH', 'FACE FOUND', ['LIVE', 'VOICE'], { key: 'FACES', value: '1' }]);
  assert.deepEqual(o.labels, ['FACE 01', 'DRIVER']);
  // A translated line has no word times of its own: it is spread over the phrase.
  assert.deepEqual(o.segments[0], { startS: 0, endS: 2, text: 'Hi everyone' });
  assert.equal(o.segments[1]!.text, 'OK');
  // The settings themselves are not touched.
  assert.equal(v.title, 'Вот это поворот');
  assert.equal(v.hook!.badge, 'СЕТКА ЛИЦА');
});

test('an answer that is short, empty or still Russian is refused', () => {
  assert.equal(typeof englishApply(video(), 'ru', '{"lines":["a"]}'), 'string');
  assert.equal(typeof englishApply(video(), 'ru', 'not json'), 'string');
  assert.equal(typeof englishApply(video(), 'ru', JSON.stringify({ lines: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'Привет'] })), 'string');
  assert.equal(typeof englishApply(video(), 'ru', JSON.stringify({ lines: ['a', 'b', 'c', 'd', 'e', 'f', 'g', ' '] })), 'string');
});
