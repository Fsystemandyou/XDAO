import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';

const src = (p: string) => new URL(`../src/${p}`, import.meta.url).href;
const hero = { candidateId: 1, heroName: 'Some Hero', story: 'история', counterpart: null };
const { looksLikeKey, saveVideoKey, videoKey } = await import(src('clips/videokey.ts'));

let videos: object[] = [];
let watched: Record<string, unknown> = {};
mock.module(src('db.ts'), {
  namedExports: {
    pool: {
      query: async (sql: string, args: unknown[]) => {
        if (sql.includes('watched = watched ||')) Object.assign(watched, JSON.parse(args[1] as string));
        return { rows: sql.startsWith('select') ? [{ videos, action: null, watched }] : [], rowCount: 1 };
      },
    },
  },
});
mock.module(src('clips/videokey.ts'), { namedExports: { videoKey: () => 'k'.repeat(30) } });
const { watchHero, watchesNow, WatchLimit } = await import(src('clips/watch.ts'));

const sent: { url: string; headers: Record<string, string>; body: { model: string; input: { uri?: string }[]; store: boolean } }[] = [];
let answers: { status: number; json: unknown }[] = [];
mock.method(globalThis, 'fetch', async (url: string, init: { headers: Record<string, string>; body: string }) => {
  sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
  const a = answers.shift()!;
  return new Response(JSON.stringify(a.json), { status: a.status });
});
const says = (o: object) => ({ status: 200, json: { steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ found: false, start: null, end: null, shows_event: false, speaker: 'hero', quote: null, reason: 'нет', ...o }) }] }] } });
const video = (id: string, durationS: number | null = 300) => ({ youtubeId: id, title: id, durationS });

test('videos are watched one after another until one has the stretch; a very long one is left out', async () => {
  videos = [video('long', 9000), video('a'), video('b'), video('c')];
  answers = [says({}), says({ found: true, start: '1:15', end: '1:41' })];
  const found = await watchHero(hero);
  assert.equal(found.startS, 74);
  assert.deepEqual(sent.map((s) => s.body.input[1]!.uri), ['https://www.youtube.com/watch?v=a', 'https://www.youtube.com/watch?v=b']);
  assert.equal(sent[0]!.body.store, false);
  // The key travels in a header, never in the address.
  assert.ok(!sent[0]!.url.includes('kkk'));
  assert.deepEqual(Object.keys(watched), ['a', 'b']);
});

test('what was watched is not watched again', async () => {
  sent.length = 0;
  answers = [says({})];
  assert.equal(await watchHero(hero), 'none');
  assert.equal(sent.length, 1);
  assert.equal(await watchHero(hero), 'nothing-left');
  assert.equal(sent.length, 1);
});

test('a video that cannot be opened does not end the search; a used-up limit does, and is not written down', async () => {
  watched = {};
  videos = [video('closed'), video('next')];
  answers = [{ status: 400, json: [{ error: { message: 'Cannot fetch content from the provided URL.' } }] }, { status: 429, json: { error: { message: 'quota' } } }];
  assert.equal(watchesNow(), true);
  await assert.rejects(watchHero(hero), WatchLimit);
  assert.deepEqual(Object.keys(watched), ['closed']);
  assert.equal(watchesNow(), false);
});

test('an overloaded model gives way to the next one, and nothing is held against the video', async () => {
  watched = {};
  videos = [video('a')];
  const busy = { status: 200, json: { error: { message: 'gemini-x is currently experiencing high demand. Please try again later.' } } };
  sent.length = 0;
  answers = [busy, says({ found: true, start: '1:15', end: '1:41' })];
  assert.equal((await watchHero(hero)).startS, 74);
  assert.equal(new Set(sent.map((s) => s.body.model)).size, 2);
  // For a few minutes only the spare one is asked; what it did not find is not taken as "not there".
  watched = {};
  sent.length = 0;
  answers = [says({})];
  await assert.rejects(watchHero(hero), /перегружена/);
  assert.deepEqual(sent.map((s) => s.body.model), ['gemini-3.5-flash-lite']);
  assert.deepEqual(watched, {});
  answers = [busy];
  await assert.rejects(watchHero(hero), /запасная тоже/);
  assert.deepEqual(watched, {});
});

test('a key or a request Google refuses is said to the operator and not held against the video', async () => {
  watched = {};
  videos = [video('a')];
  answers = [{ status: 400, json: [{ error: { message: 'API key not valid. Please pass a valid API key.' } }] }];
  await assert.rejects(watchHero(hero), /не принял ключ/);
  answers = [{ status: 400, json: [{ error: { message: 'Unknown parameter: input[1].uri' } }] }];
  await assert.rejects(watchHero(hero), /Gemini отказал/);
  assert.deepEqual(watched, {});
});

test('the key takes one line of .env and leaves the others alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xdao-key-'));
  const file = join(dir, '.env');
  try {
    writeFileSync(file, 'A=1\r\nVIDEO_API_KEY=old\r\n# note\r\nB=2');
    saveVideoKey('x'.repeat(39), file);
    assert.equal(readFileSync(file, 'utf8'), `A=1\r\n# note\r\nB=2\r\nVIDEO_API_KEY=${'x'.repeat(39)}\r\n`);
    assert.equal(videoKey(file), 'x'.repeat(39));
    assert.throws(() => saveVideoKey('bad\nPANEL_PASSWORD=1', file));
    assert.equal(looksLikeKey('short'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
