import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { logToFile, stamped } from '../src/logfile';

describe('the log file', () => {
  it('puts the time before lines that have none', () => {
    const now = new Date('2026-12-17T10:00:00Z');
    assert.equal(stamped('one\n2026-12-17T09:00:00.000Z two', now), '2026-12-17T10:00:00.000Z one\n2026-12-17T09:00:00.000Z two');
  });

  it('is set aside when too big, at the start and while running', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xdao-log-'));
    const kept = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    try {
      const file = join(dir, 'x.log');
      writeFileSync(file, 'a'.repeat(5 * 1024 * 1024 + 1));
      console.log = () => undefined;
      assert.equal(logToFile(dir, 'x'), file);
      assert.ok(existsSync(join(dir, 'x.1.log')));
      assert.ok(statSync(file).size < 1000);
      writeFileSync(file, 'b'.repeat(5 * 1024 * 1024 + 1));
      for (let i = 0; i < 500; i++) console.log('line');
      assert.ok(statSync(file).size < 100_000);
    } finally {
      Object.assign(console, kept);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
