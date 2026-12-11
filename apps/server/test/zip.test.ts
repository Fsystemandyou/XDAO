import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { zipStore } from '../src/zip';

describe('zip archive', () => {
  it('has the right structure and records every file', () => {
    const zip = zipStore([
      { name: 'clip.mp4', data: Buffer.from([0, 1, 2, 3, 255]) },
      { name: 'пост.txt', data: Buffer.from('She said no.\n', 'utf8') },
    ]);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    assert.equal(zip.readUInt16LE(end + 10), 2);
    assert.equal(zip.readUInt32LE(zip.readUInt32LE(end + 16)), 0x02014b50);
  });

  it('opens with a real unzip program, when one is installed', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'xdao-zip-'));
    try {
      const file = join(dir, 'a.zip');
      writeFileSync(file, zipStore([{ name: 'clip.bin', data: Buffer.alloc(70_000, 7) }, { name: 'post.txt', data: Buffer.from('Текст поста', 'utf8') }]));
      try {
        execFileSync('unzip', ['-o', '-q', file, '-d', dir]);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('unzip is not installed');
        throw err;
      }
      assert.equal(readFileSync(join(dir, 'post.txt'), 'utf8'), 'Текст поста');
      assert.equal(readFileSync(join(dir, 'clip.bin')).length, 70_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
