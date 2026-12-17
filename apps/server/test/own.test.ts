import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { ownPath, receive, TooBig } from '../src/clips/own';
import { pool } from '../src/db';

describe("the operator's own file", () => {
  let dir = '';
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'own-test-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
    await pool.end();
  });

  it('is written as it comes', async () => {
    const id = await receive(7, Readable.from([Buffer.from('ab'), Buffer.from('cd')]), dir, 4);
    assert.match(id, /^file:7-\d+\.video$/);
    assert.equal(await readFile(ownPath(id, dir), 'utf8'), 'abcd');
    await rm(ownPath(id, dir));
  });

  it('leaves nothing behind when it is too big or breaks off', async () => {
    await assert.rejects(receive(7, Readable.from([Buffer.from('abc'), Buffer.from('de')]), dir, 4), TooBig);
    const broken = Readable.from((async function* () {
      yield Buffer.from('a');
      throw new Error('gone');
    })());
    await assert.rejects(receive(7, broken, dir), /gone/);
    assert.deepEqual(await readdir(dir), []);
  });

  it('cannot point outside the folder', () => {
    assert.equal(ownPath('file:../../.env', dir), join(dir, '.env'));
  });
});
