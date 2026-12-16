import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isBusy, retryDelayMs } from '../src/enrich/pace';

describe('waiting for Wikimedia', () => {
  it('knows "later" from other answers', () => {
    assert.ok(isBusy(429) && isBusy(503));
    assert.ok(!isBusy(200) && !isBusy(404));
  });

  it('waits longer each time and then gives up', () => {
    assert.deepEqual([1, 2, 3, 4].map((n) => retryDelayMs(n, null)), [5_000, 15_000, 30_000, null]);
  });

  it('does what the server asks, unless it asks for too long', () => {
    assert.equal(retryDelayMs(1, '12'), 12_000);
    assert.equal(retryDelayMs(1, '0'), 1_000);
    assert.equal(retryDelayMs(1, '3600'), null);
    const now = Date.parse('2026-12-15T15:00:00Z');
    assert.equal(retryDelayMs(1, 'Tue, 15 Dec 2026 15:00:20 GMT', now), 20_000);
    assert.equal(retryDelayMs(1, 'soon'), 5_000);
  });
});
