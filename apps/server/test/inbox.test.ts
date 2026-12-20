import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { filterNote, oldInNote, sweepFolder } from '../src/collect/inbox';
import { config } from '../src/config';

const batch = (id: string) =>
  JSON.stringify([{ url: `https://x.com/someone/status/${id}`, text: `Post ${id}`, views: 10, views_at: '2026-12-17T10:00:00Z' }]);
const A = '2133242288033669272';
const B = '2133240562593522109';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xdao-inbox-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const files = async (sub: string) => (await readdir(join(dir, sub))).filter((n) => n.endsWith('.json'));

describe('inbox folder', () => {
  it('leaves a file that may still be being written', async () => {
    await writeFile(join(dir, 'feed.json'), batch(A));
    const swept = await sweepFolder(dir, async () => assert.fail('must not be read'), 60_000);
    assert.equal(swept.files, 0);
    assert.deepEqual(await files('.'), ['feed.json']);
  });

  it('does not lose a batch written under the same name while the first is stored', async () => {
    const seen: string[] = [];
    const store = async (posts: { id: string }[]) => {
      seen.push(...posts.map((p) => p.id));
      if (seen.length === 1) await writeFile(join(dir, 'feed.json'), batch(B));
      return { created: posts.length, measured: posts.length };
    };
    await writeFile(join(dir, 'feed.json'), batch(A));
    assert.equal((await sweepFolder(dir, store, -1000)).created, 1);
    assert.equal((await sweepFolder(dir, store, -1000)).created, 1);
    assert.deepEqual(seen, [A, B]);
    assert.equal((await files('done')).length, 2);
    assert.equal((await files('taken')).length, 0);
  });

  it('keeps a file the database could not take and stores it later', async () => {
    await writeFile(join(dir, 'feed.json'), batch(A));
    await assert.rejects(sweepFolder(dir, async () => Promise.reject(new Error('no database')), -1000), /no database/);
    assert.equal((await files('taken')).length, 1);
    assert.equal((await sweepFolder(dir, async () => ({ created: 1, measured: 1 }), -1000)).created, 1);
    assert.equal((await files('taken')).length, 0);
  });

  it('puts away a file the database will never take, and reads the ones behind it', async () => {
    await writeFile(join(dir, 'a.json'), batch(A));
    await writeFile(join(dir, 'b.json'), batch(B));
    const store = async (posts: { id: string }[]) => {
      if (posts[0]!.id === A) throw Object.assign(new Error('value out of range'), { code: '22003' });
      return { created: 1, measured: 1 };
    };
    const swept = await sweepFolder(dir, store, -1000);
    assert.deepEqual([swept.files, swept.created], [2, 1]);
    assert.equal((await files('bad')).length, 1);
    assert.match(await readFile(join(dir, 'bad', (await readdir(join(dir, 'bad'))).find((n) => n.endsWith('.error.txt'))!), 'utf8'), /База не приняла/);
    assert.equal((await files('taken')).length, 0);
  });

  it('writes down what each file held', async () => {
    const rows: string[] = [];
    const journal = async (f: { posts: number; created: number | null; noPicture: number; broken: string | null }) => {
      rows.push([f.posts, f.created, f.noPicture, f.broken !== null].join());
    };
    await writeFile(join(dir, 'a.json'), batch(A));
    await writeFile(join(dir, 'b.json'), '[{');
    await sweepFolder(dir, async () => ({ created: 1, measured: 1 }), -1000, journal);
    assert.deepEqual(rows.sort(), ['0,,0,true', '1,1,1,false']);
  });

  it('counts the posts the intake left out and says why beside the file', async () => {
    const rows: number[] = [];
    await writeFile(join(dir, 'feed.json'), batch(A));
    const swept = await sweepFolder(dir, async () => ({ created: 0, measured: 0, filtered: 1, filterNote: filterNote(1, 0, { maxAgeDays: 3, minViews: 1000 }) }), -1000, async (f) => {
      rows.push(f.filtered);
    });
    assert.equal(swept.filtered, 1);
    assert.deepEqual(rows, [1]);
    const note = (await readdir(join(dir, 'done'))).find((n) => n.endsWith('.skipped.txt'))!;
    assert.equal(await readFile(join(dir, 'done', note), 'utf8'), 'Новыми не взяты: 1 старше 3 суток.');
  });

  it('takes its limits from the settings: 3 days and 1000 views unless set otherwise', () => {
    assert.deepEqual([config.inboxMaxAgeDays, config.inboxMinViews], [3, 1000]);
    assert.equal(filterNote(0, 0, { maxAgeDays: 3, minViews: 1000 }), undefined);
    assert.equal(filterNote(2, 5, { maxAgeDays: 3, minViews: 1000 }), 'Новыми не взяты: 2 старше 3 суток, 5 с просмотрами меньше 1000.');
  });

  it('puts a broken file aside with a note', async () => {
    await writeFile(join(dir, 'feed.json'), '[{');
    await sweepFolder(dir, async () => assert.fail('must not be stored'), -1000);
    const [name] = await files('bad');
    assert.match(await readFile(join(dir, 'bad', `${name}.error.txt`), 'utf8'), /JSON/);
  });
});

it('the reason is read back from the note beside an old file', () => {
  const rule = { maxAgeDays: 3, minViews: 1000 };
  assert.equal(oldInNote(filterNote(50, 2, rule)!), 50);
  assert.equal(oldInNote(`${filterNote(0, 7, rule)}\nпост 3: пустой текст (text)`), 0);
  assert.equal(oldInNote('пост 3: пустой текст (text)'), null);
});
