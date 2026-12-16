import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastLine } from '../src/clips/lastline';

describe('what a tool says went wrong', () => {
  it('is its error, not the advice printed after it', () => {
    assert.equal(lastLine('WARNING: slow\nERROR: [youtube] abc: not available in your country\nYou might want to use a VPN\n'), 'ERROR: [youtube] abc: not available in your country');
    assert.equal(lastLine('one\r\ntwo\r\n'), 'two');
    assert.equal(lastLine('  '), '');
  });
});
