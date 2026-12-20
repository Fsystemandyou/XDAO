import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DiskCache } from '../src/web/cache';

describe('articles kept on the disk', () => {
  it('gives back what was put, not what is too old, and keeps the folder small', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xdao-cache-'));
    try {
      const cache = new DiskCache(dir, 60_000, 2);
      assert.equal(await cache.get('Cher'), undefined);
      await cache.put('Cher', { html: '<p>Имя</p>' });
      assert.deepEqual(await cache.get('Cher'), { html: '<p>Имя</p>' });
      // Not -1: on Windows the time written on a file may run a millisecond ahead of the clock the program reads.
      assert.equal(await new DiskCache(dir, -60_000, 2).get('Cher'), undefined);
      for (const f of readdirSync(dir)) writeFileSync(join(dir, f), 'broken');
      assert.equal(await cache.get('Cher'), undefined);
      for (const name of ['a', 'b', 'c', 'd']) await cache.put(name, name);
      await new DiskCache(dir, 60_000, 2).put('e', 'e');
      assert.equal(readdirSync(dir).length, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
