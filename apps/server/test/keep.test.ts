import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterFall } from '../src/keep';

describe('what to do when a program of the project falls', () => {
  it('starts it again, later and later, and gives up when it cannot get up', () => {
    assert.equal(afterFall(0, 0), 'stop');
    assert.deepEqual(afterFall(1, 0), { restartInMs: 5_000 });
    assert.deepEqual([1, 2, 3, 4].map((n) => afterFall(null, n)), [5, 10, 20, 40].map((s) => ({ restartInMs: s * 1000 })));
    assert.equal(afterFall(1, 5), 'stop');
  });

  it('with nobody at the window it never gives up, only tries more rarely', () => {
    assert.deepEqual(afterFall(1, 2, true), { restartInMs: 10_000 });
    assert.deepEqual([5, 6, 50].map((n) => afterFall(1, n, true)), [300, 300, 300].map((s) => ({ restartInMs: s * 1000 })));
    // It ended by itself: another dispatcher works already.
    assert.equal(afterFall(0, 9, true), 'stop');
  });
});
