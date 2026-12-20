import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apart, buildPicture, buildWritePrompt, judge, learn, learnedPrompt, markOf, matchPublished, risingOf, textShare, viewsAt, type PicturePost, type Reading, type ToldCause } from '../src/index';

const NOW = new Date('2026-12-20T12:00:00Z');
const back = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/* ---------- recognising our own texts ---------- */

const WRITTEN = `Tobias Renner asked for the same pay as everyone else on set. The network said no, and he walked away from the biggest show on television that very week.

In the video below he tells how the call went. I think he knew exactly what it would cost him.`;

test('a text changed a little before posting is recognised, another one about the same man is not', () => {
  const edited = WRITTEN.replace('asked for the same pay', 'demanded the same money').replace('I think he knew exactly what it would cost him.', '');
  assert.ok(textShare(WRITTEN, edited) > 0.7);
  const other = `Tobias Renner bought back the house his parents had lost in 1998. He never told them who the buyer was, and they found out from a newspaper at breakfast.`;
  assert.ok(textShare(WRITTEN, other) < 0.1);
});

test('two or three words in common prove nothing', () => {
  assert.equal(textShare('He walked away from the show', WRITTEN), 0);
});

test('a text gets its first post, and never one the operator took off or one older than the text', () => {
  const draft = { id: 7, texts: ['', WRITTEN], createdAt: back(50), not: [] as string[] };
  const post = (postId: string, h: number) => ({ postId, text: WRITTEN, postedAt: back(h) });
  assert.deepEqual(matchPublished([post('2', 10), post('1', 20), post('0', 60)], [draft]), [{ postId: '1', id: 7, share: 1 }]);
  assert.deepEqual(matchPublished([post('2', 10), post('1', 20)], [{ ...draft, not: ['1'] }]).map((m) => m.postId), ['2']);
});

/* ---------- taking off ---------- */

const reading = (postedAt: string, h: number, views: number | null): Reading => ({ at: new Date(Date.parse(postedAt) + h * 3_600_000).toISOString(), views, likes: null, reposts: null, replies: null, quotes: null, bookmarks: null });
/** A post read every half an hour, gathering `perHour` an hour for its first `until` hours. */
const course = (ageH: number, perHour: number, until = 100, every = 0.5) => {
  const postedAt = back(ageH);
  const readings: Reading[] = [];
  for (let h = every; h <= Math.min(ageH, 50); h += every) readings.push(reading(postedAt, h, Math.round(perHour * Math.min(h, until))));
  return { postedAt, readings };
};

test('views at an age lie between the readings around it; a hole says nothing', () => {
  const at = back(40);
  assert.equal(viewsAt([reading(at, 1, 100), reading(at, 2, 300)], at, 1.5), 200);
  assert.equal(viewsAt([reading(at, 20, 9000)], at, 2), null, 'the first hours were not read');
  assert.equal(viewsAt([reading(at, 1, 100)], at, 3), null, 'it was never read that old');
});

test('a post is taking off against the others at the same age', () => {
  const others = [72, 96, 120, 144, 168].map((h) => course(h, 100));
  const got = risingOf(course(3, 400), others, 5000, NOW);
  assert.equal(got, null, 'four times the pace, but 1 200 of the usual 5 000 is still nothing');
  const hot = risingOf(course(5, 400), others, 5000, NOW)!;
  assert.deepEqual([hot.by, hot.times, hot.hours, hot.views, hot.perHour], ['pace', 4, 5, 2000, 400]);
  assert.equal(risingOf(course(5, 150), others, 1000, NOW), null, 'half as fast again is an ordinary difference');
});

test('without the first hours of the others only passing the whole usual counts', () => {
  const old = [72, 96, 120, 144, 168].map((h) => ({ postedAt: back(h), readings: [reading(back(h), h - 1, 4000)] }));
  assert.deepEqual(risingOf(course(4, 1000), old, 3000, NOW)?.by, 'usual');
  assert.equal(risingOf(course(4, 500), old, 3000, NOW), null);
  assert.equal(risingOf(course(20, 200), old, 3000, NOW), null, 'by the next day an ordinary post is there too');
});

test('what has stopped growing, or was read long ago, is not taking off', () => {
  const others = [72, 96, 120, 144, 168].map((h) => course(h, 100));
  assert.equal(risingOf(course(20, 2000, 8), others, 1000, NOW), null);
  const stale = course(10, 900);
  assert.equal(risingOf({ ...stale, readings: stale.readings.slice(0, 8) }, others, 1000, NOW), null);
});

/* ---------- what works ---------- */

const pic = (i: number, views: number, more: Partial<PicturePost> = {}): PicturePost => ({ postId: String(i), text: `Story number one hundred about a man and his house, told plainly.`, postedAt: back(50 + i * 12), views, media: 'video', videoS: 40, topic: null, style: null, ...more });
/** Ups and downs that repeat, not chance. */
const wave = (i: number) => 1000 + ((i * 37) % 11) * 60;

test('the growth of the account itself is not the merit of its latest posts', () => {
  const growing = Array.from({ length: 60 }, (_, i) => pic(i, Math.round(wave(i) * 1.06 ** (60 - i)), { media: i < 30 ? 'video' : 'image', videoS: null }));
  const marks = buildPicture(judge(growing, NOW), 'UTC').traits.filter((t) => t.by === 'media').map((t) => t.mark);
  assert.deepEqual(marks, ['same', 'same']);
});

test('a real difference is named, a small pile is not', () => {
  const posts = Array.from({ length: 40 }, (_, i) => pic(i, i % 3 === 0 ? wave(i) * 3 : wave(i), { topic: i % 3 === 0 ? 'деньги' : 'семья', text: i === 5 ? 'He had 5 dollars left and a whole house to pay for, with nobody to ask.' : pic(i, 0).text }));
  const traits = buildPicture(judge(posts, NOW), 'UTC').traits;
  const mark = (name: string) => traits.find((t) => t.name === name)?.mark;
  assert.deepEqual([mark('деньги'), mark('семья'), mark('с числом')], ['up', 'down', 'few']);
  assert.equal(traits.some((t) => t.name === 'с видео'), false, 'all have it: nothing to compare with');
});

test('luck seldom passes for a cause', () => {
  // A plain generator with a fixed seed: the test must not depend on the day.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let named = 0;
  for (let run = 0; run < 400; run++) {
    const draw = (n: number) => Array.from({ length: n }, () => Math.exp(3 * random() + 2 * random()));
    const mark = markOf(draw(12), draw(28));
    if (mark === 'up' || mark === 'down') named++;
  }
  assert.ok(named / 400 < 0.02, `${named} of 400`);
});

test('equal groups are not apart, wholly different ones are', () => {
  assert.equal(apart([1, 1, 1], [1, 1, 1]), 0);
  assert.ok(apart([9, 10, 11, 12, 13, 14, 15, 16], [1, 2, 3, 4, 5, 6, 7, 8]) > 3);
});

/* ---------- what the writer is told ---------- */

const told = (postId: string, effect: 'plus' | 'minus', more: Partial<ToldCause> = {}): ToldCause => ({ postId, where: 'text', effect, what: `cause of ${postId}`, evidence: ['F1'], against: [], sure: 'medium', ...more });

test('the writer sees the best and the worst openings, and causes that agree with the count', () => {
  const posts = Array.from({ length: 20 }, (_, i) => pic(i, i === 3 ? 9000 : i === 4 ? 100 : wave(i), { text: `Opening ${i} is here. Second sentence of it. Third that nobody needs to see.` }));
  const l = learn(judge(posts, NOW), [], [told('3', 'plus'), told('4', 'minus'), told('3', 'minus'), told('4', 'plus'), told('3', 'plus', { sure: 'guess' }), told('3', 'plus', { where: 'video' })]);
  assert.deepEqual([l.strong.map((p) => p.postId), l.weak.map((p) => p.postId)], [['3'], ['4']]);
  assert.equal(l.strong[0]!.opening, 'Opening 3 is here. Second sentence of it.');
  assert.deepEqual(l.causes.map((c) => c.postId + c.effect), ['3plus', '4minus']);
  const prompt = buildWritePrompt({ heroName: 'A', descriptor: null, story: 's', yearPublic: null, counterpart: null, style: 'C', ownStyle: '', sample: null, material: 'm', hasClip: false, maxChars: 1500, learned: l });
  assert.match(prompt, /Opening 3 is here/);
  assert.match(prompt, /Take the manner only/);
  assert.ok(prompt.indexOf('own_results') < prompt.indexOf('Rules:'));
});

test('with few posts nothing is taught and the prompt is as it was', () => {
  const l = learn(judge(Array.from({ length: 8 }, (_, i) => pic(i, i === 3 ? 9000 : wave(i))), NOW), [], []);
  assert.equal(learnedPrompt(l), '');
  const ask = { heroName: 'A', descriptor: null, story: 's', yearPublic: null, counterpart: null, style: 'C' as const, ownStyle: '', sample: null, material: 'm', hasClip: false, maxChars: 1500 };
  assert.equal(buildWritePrompt({ ...ask, learned: l }), buildWritePrompt(ask));
});
