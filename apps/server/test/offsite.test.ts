import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { asGitSeesIt, githubPath, githubRepo, sendCopies } from '../src/offsite';

it('reads the name of a GitHub repository', () => {
  for (const url of ['https://github.com/a/b-c.git', 'https://github.com/a/b-c', 'git@github.com:a/b-c.git']) assert.equal(githubRepo(url), 'a/b-c');
  assert.equal(githubRepo('C:/copies.git'), null);
  // The ways a server nobody sits at writes it: with a key or a name before the host, over ssh, with www, in capitals.
  for (const url of ['https://abc123@github.com/a/b-c', 'https://x-access-token:abc123@github.com/a/b-c.git', 'ssh://git@github.com/a/b-c.git', 'https://www.github.com/a/b-c', 'https://GitHub.com/a/b-c.git', ' https://github.com/a/b-c/ ', 'git@GitHub.com:a/b-c'])
    assert.equal(githubRepo(url), 'a/b-c', url);
  for (const url of ['https://gitlab.com/a/b-c.git', 'https://github.com.evil.example/a/b-c', 'https://example.com/github.com/a/b-c', '', 'not an address']) assert.equal(githubRepo(url), null, url);
});

it('tells GitHub by the host, not by the words in the address', () => {
  for (const other of ['https://example.com/github.com/a/b-c', 'C:/copies/github.com-mirror.git', '/srv/git/github.com/x.git', 'git@git.example.com:github.com/a.git']) {
    assert.equal(githubPath(other), null, other);
    assert.equal(githubRepo(other), null, other);
  }
  // GitHub, but not an address of a repository: the caller refuses it.
  assert.equal(githubRepo('https://github.com/just-a-name'), null);
  assert.notEqual(githubPath('https://github.com/just-a-name'), null);
  assert.equal(githubRepo('https://GITHUB.com/Owner/Repo.GIT'), 'Owner/Repo');
  // GitHub's other names and spellings are GitHub too.
  for (const same of ['ssh://git@ssh.github.com:443/a/b-c.git', 'git@ssh.github.com:a/b-c.git', 'github.com:a/b-c.git', 'https://github.com./a/b-c.git']) assert.equal(githubRepo(same), 'a/b-c', same);
  for (const other of ['https://notgithub.com/a/b', 'git@notgithub.com:a/b.git', 'nas:/volume1/git/github.com.git', '//server/share/github.com/x.git']) assert.equal(githubPath(other), null, other);
});

it('sees through the short names git and ssh are set up with', async () => {
  // Stand-ins for "git ls-remote --get-url" and "ssh -G": nothing is run.
  const ask = async (cmd: string, args: string[]) => {
    if (cmd === 'git') return args[2] === 'backup:copies' ? 'git@gh:a/b-c.git\n' : `${args[2]}\n`;
    return `user git\nhostname ${args[1] === 'gh' ? 'github.com' : args[1]}\nport 22\n`;
  };
  assert.equal(githubRepo(await asGitSeesIt('git@gh:a/b-c.git', ask)), 'a/b-c');
  assert.equal(githubRepo(await asGitSeesIt('backup:copies', ask)), 'a/b-c');
  assert.equal(githubRepo(await asGitSeesIt('ssh://git@gh/a/b-c.git', ask)), 'a/b-c');
  assert.equal(githubRepo('git@github.com:a/b-c.wiki.git'), 'a/b-c');
  // GitHub, but not where repositories live: nothing to look at, so the caller refuses it.
  assert.equal(githubRepo('https://gist.github.com/owner/0123abcd.git'), null);
  assert.notEqual(githubPath('https://gist.github.com/owner/0123abcd.git'), null);
  // Asked from the folder the copies go from, git is asked where it will really send.
  const sees: string[][] = [];
  assert.equal(await asGitSeesIt('anything', async (cmd, args) => (sees.push([cmd, ...args]), cmd === 'git' ? 'C:/copies.git\n' : ''), 'C:/work'), 'C:/copies.git');
  assert.deepEqual(sees[0], ['git', '-C', 'C:/work', 'remote', 'get-url', '--push', 'copies']);
  // And when git does not say, nothing is taken on trust.
  await assert.rejects(asGitSeesIt('backup:a/b.git', async () => '', 'C:/work'), /не проверено/);
  // Other places stay what they are, and so does everything when neither command is there.
  for (const other of ['git@nas:/volume1/copies.git', 'C:/copies.git', 'https://git.example.com/a/b.git', '//server/share/x.git']) assert.equal(githubPath(await asGitSeesIt(other, ask)), null, other);
  assert.equal(await asGitSeesIt('git@gh:a/b-c.git', async () => ''), 'git@gh:a/b-c.git');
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
