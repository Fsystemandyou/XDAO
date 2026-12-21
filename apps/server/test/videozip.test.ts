import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { zipLength, zipStream } from '../src/videos/zip';

const whole = async (s: AsyncIterable<Buffer>) => {
  const all: Buffer[] = [];
  for await (const b of s) all.push(Buffer.from(b));
  return Buffer.concat(all);
};

test('a ZIP of parts as they are: the length told ahead is the length sent, and every entry reads back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-zip-'));
  try {
    const a = Buffer.alloc(200_000, 7);
    const b = Buffer.from('второй файл');
    await writeFile(join(dir, 'a'), a);
    await writeFile(join(dir, 'b'), b);
    const entries = [{ name: '01 часть.mp4', path: join(dir, 'a'), bytes: a.length }, { name: '02 part.mp4', path: join(dir, 'b'), bytes: b.length }];
    const zip = await whole(zipStream(entries));
    assert.equal(zip.length, zipLength(entries));
    // The end record points at the central directory, and each entry there at its data.
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    assert.equal(zip.readUInt16LE(end + 10), 2);
    let at = zip.readUInt32LE(end + 16);
    for (const [i, want] of [a, b].entries()) {
      assert.equal(zip.readUInt32LE(at), 0x02014b50);
      const nameLength = zip.readUInt16LE(at + 28);
      assert.equal(zip.subarray(at + 46, at + 46 + nameLength).toString('utf8'), entries[i]!.name);
      assert.equal(zip.readUInt32LE(at + 16), crc32(want) >>> 0);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26);
      assert.deepEqual(zip.subarray(start, start + want.length), want);
      at += 46 + nameLength;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a file that changed size under the ZIP stops it instead of sending a broken archive', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-zip-'));
  try {
    await writeFile(join(dir, 'a'), 'abc');
    await assert.rejects(whole(zipStream([{ name: 'a', path: join(dir, 'a'), bytes: 4 }])), /изменился/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
