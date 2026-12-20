import assert from 'node:assert/strict';
import { test } from 'node:test';
import { facePlan, faceShift, parseFaces } from '../src/index';

const wide = { width: 1280, height: 720 };

test('frames are spread over the clip, fewer for a short one', () => {
  const plan = facePlan({ ...wide, durationS: 90 });
  assert.equal(plan.times.length, 9);
  assert.deepEqual([plan.times[0], plan.times[8], plan.frameHeight], [5, 85, 270]);
  assert.equal(facePlan({ ...wide, durationS: 3.4 }).times.length, 3);
  assert.equal(facePlan({ ...wide, durationS: 0.5 }).times.length, 1);
});

test('reads the places, passing over frames without a person and numbers that cannot be', () => {
  const plan = facePlan({ ...wide, durationS: 90 });
  const frames = [{ n: 1, x: 40 }, { n: 2, x: null }, { n: 3, x: 140 }, { n: 12, x: 50 }, { n: 4, x: 42 }, { n: 4, x: 44 }];
  assert.deepEqual(parseFaces(JSON.stringify({ frames }), plan), [40, 44]);
  assert.deepEqual(parseFaces('{"frames":"none"}', plan), []);
});

test('the upright frame stands where the face stays in it the longest', () => {
  assert.equal(faceShift([], wide), null);
  assert.equal(faceShift([50], { width: 720, height: 1280 }), null, 'nothing to choose in an upright video');
  assert.deepEqual(faceShift([50, 50, 50], wide), { shift: 50, kept: 3 });
  // Seven frames with the face on the left, two elsewhere: the two are given up.
  const left = faceShift([30, 31, 29, 30, 30, 32, 30, 80, 85], wide)!;
  assert.equal(left.kept, 7);
  assert.ok(left.shift >= 18 && left.shift <= 26, String(left.shift));
  // A face at the very edge: the strip cannot be centred on it, but it is in the frame.
  assert.deepEqual(faceShift([4, 4], wide), { shift: 0, kept: 2 });
});
