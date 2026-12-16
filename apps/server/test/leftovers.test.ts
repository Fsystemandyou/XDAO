import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { sweepLeftovers } from '../src/leftovers';

it('removes old working folders of this project and nothing else', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xdao-sweep-'));
  try {
    for (const name of ['xdao-cut-a', 'xdao-llm-b', 'somebody-else', 'xdao-sweep-c']) mkdirSync(join(dir, name));
    assert.equal(await sweepLeftovers(dir), 0);
    assert.equal(await sweepLeftovers(dir, Date.now() + 7 * 3600_000), 2);
    assert.deepEqual(readdirSync(dir).sort(), ['somebody-else', 'xdao-sweep-c']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
