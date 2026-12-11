import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { byteRange } from '../src/range';

describe('byte ranges for the clip player', () => {
  it('reads the usual forms', () => {
    assert.deepEqual(byteRange('bytes=0-', 1000), { start: 0, end: 999 });
    assert.deepEqual(byteRange('bytes=500-', 1000), { start: 500, end: 999 });
    assert.deepEqual(byteRange('bytes=100-199', 1000), { start: 100, end: 199 });
    assert.deepEqual(byteRange('bytes=-200', 1000), { start: 800, end: 999 });
    assert.deepEqual(byteRange('bytes=900-5000', 1000), { start: 900, end: 999 });
    assert.deepEqual(byteRange('bytes=-5000', 1000), { start: 0, end: 999 });
  });

  it('sends the whole file when there is no usable header', () => {
    assert.equal(byteRange(undefined, 1000), null);
    assert.equal(byteRange('bytes=-', 1000), null);
    assert.equal(byteRange('items=0-5', 1000), null);
    assert.equal(byteRange('bytes=0-1,5-9', 1000), null);
  });

  it('refuses a stretch outside the file', () => {
    assert.equal(byteRange('bytes=1000-', 1000), 'unsatisfiable');
    assert.equal(byteRange('bytes=300-200', 1000), 'unsatisfiable');
    assert.equal(byteRange('bytes=-0', 1000), 'unsatisfiable');
  });
});
