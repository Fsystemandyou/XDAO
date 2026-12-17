import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { githubRepo, sendCopies } from '../src/offsite';

it('reads the name of a GitHub repository', () => {
  for (const url of ['https://github.com/a/b-c.git', 'https://github.com/a/b-c', 'git@github.com:a/b-c.git']) assert.equal(githubRepo(url), 'a/b-c');
  assert.equal(githubRepo('C:/copies.git'), null);
});

it('sends the copies once, and only what the folder has now', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-test-'));
  try {
    const remote = join(dir, 'remote.git');
    const from = join(dir, 'from');
    execFileSync('git', ['init', '--quiet', '--bare', remote]);
    execFileSync('git', ['init', '--quiet', from]);
    const isCopy = (n: string) => n.endsWith('.dump');
    const there = () => execFileSync('git', ['--git-dir', remote, 'ls-tree', '--name-only', 'backups'], { encoding: 'utf8' }).trim().split('\n');

    await writeFile(join(from, '1.dump'), 'one');
    await writeFile(join(from, 'note.txt'), 'private');
    assert.equal(await sendCopies(from, '', isCopy), null);
    assert.equal(await sendCopies(from, remote, isCopy), 1);
    assert.equal(await sendCopies(from, remote, isCopy), null);
    await writeFile(join(from, '2.dump'), 'two');
    await rm(join(from, '1.dump'));
    assert.equal(await sendCopies(from, remote, isCopy), 1);
    assert.deepEqual(there(), ['2.dump']);
    assert.equal(execFileSync('git', ['--git-dir', remote, 'rev-list', '--count', 'backups'], { encoding: 'utf8' }).trim(), '1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
