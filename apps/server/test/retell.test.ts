/**
 * A dry run of the retelling of hits: the model and the database are stand-ins, nothing real is asked. It runs the
 * loop itself, not a copy of it, and holds what two readings of the code found broken in it: a post that makes the
 * model answer with nothing is found by halves and pays alone; one niche's posts under suspicion do not get in the
 * way of another niche; and while the models are away nothing is asked and nobody loses an attempt.
 * Needs node's --experimental-test-module-mocks (see "test" in the root package.json).
 */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const src = (p: string) => new URL(`../src/${p}`, import.meta.url).href;

interface Post { id: string; niche: number; retelling: string | null; attempts: number }
let posts: Post[] = [];
/** What the model does with the posts it is asked about: an answer, or a thrown failure. */
let model: (ids: string[]) => string = () => '[]';
const questions: string[][] = [];
let lastAsked: string[] = [];
class QuotaError extends Error {}
const { noteAnswer } = await import(src('llm/blame.ts'));

const told = (ids: string[]) => JSON.stringify({ retellings: ids.map((id) => ({ post_id: id, retelling: `Пересказ поста ${id}: человек сделал то, чего от него никто не ждал, и об этом узнали все.` })) });

mock.module(src('db.ts'), {
  namedExports: {
    pool: {
      query: async (sql: string, params: unknown[] = []) => {
        if (/^\s*select p\.id/.test(sql)) {
          const [niche, most, limit, only] = params as [number, number, number, string[] | null];
          const rows = posts.filter((p) => p.niche === niche && p.retelling === null && p.attempts < most && (!only || only.includes(p.id))).slice(0, limit);
          return { rows: rows.map((p) => ({ id: p.id, author_handle: 'someone', text: `The text of ${p.id}` })), rowCount: rows.length };
        }
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]) as string[];
        const mine = posts.filter((p) => ids.includes(p.id));
        if (/retelling_attempts \+ 1/.test(sql)) {
          for (const p of mine) p.attempts++;
          lastAsked = ids;
        } else if (/retelling_attempts - 1/.test(sql)) for (const p of mine) p.attempts = Math.max(0, p.attempts - 1);
        else if (/set retelling = \$2/.test(sql)) for (const p of mine) p.retelling = String(params[1]);
        else throw new Error(`a question the stand-in does not know: ${sql}`);
        return { rows: [], rowCount: mine.length };
      },
    },
  },
});
mock.module(src('llm/index.ts'), {
  namedExports: {
    QuotaError,
    generateJson: async () => {
      questions.push(lastAsked);
      const text = model(lastAsked);
      noteAnswer('first-tool'); // as the real one does on every answer
      return { text };
    },
  },
});

mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 18, 3) });
const { retellHits } = await import(src('collect/reteller.ts'));
const quiet = mock.method(console, 'error', () => undefined);

const make = (niche: number, n: number): Post[] => Array.from({ length: n }, (_, i) => ({ id: `n${niche}p${i}`, niche, retelling: null, attempts: 0 }));
/** The dispatcher's minutes: every niche is asked once a minute. */
const minutes = async (n: number, niches: number[]) => {
  for (let i = 0; i < n; i++) {
    for (const niche of niches) await retellHits(niche).catch(() => undefined);
    mock.timers.tick(60_000);
  }
};

test('a post that makes the model answer with nothing is found by halves, in a niche of its own', async () => {
  posts = [...make(1, 12), ...make(2, 5)];
  const bad = 'n1p7';
  model = (ids) => (ids.includes(bad) ? '{"retellings": []}' : told(ids));
  questions.length = 0;

  await minutes(8, [1, 2]);
  // Within minutes, not quarters of an hour: everything but the one post is retold, and nobody else paid.
  assert.deepEqual(posts.filter((p) => p.retelling === null).map((p) => p.id), [bad]);
  assert.equal(posts.find((p) => p.id === bad)!.attempts, 2, 'both its attempts, each asked about alone');
  const wasted = questions.filter((q) => q.includes(bad)).length;
  assert.ok(wasted <= 6, `${wasted} questions with nothing in the answer`);
  assert.ok(questions.every((q) => new Set(q.map((id) => id.slice(0, 2))).size === 1), 'no question mixes two niches');

  // Given up on, it stands in nobody's way and is not asked about again: a new post is retold in the usual order.
  posts.push({ id: 'n1new', niche: 1, retelling: null, attempts: 0 });
  await minutes(17, [1, 2]);
  assert.ok(posts.find((p) => p.id === 'n1new')!.retelling);
  assert.equal(questions.filter((q) => q.includes(bad)).length, wasted);
});

test('while the models are away nothing is asked in a hurry and nobody loses an attempt', async () => {
  posts = make(3, 12);
  model = () => '{"retellings": []}';
  questions.length = 0;
  await minutes(1, [3]); // the batch comes under suspicion
  assert.equal(questions.length, 1);
  model = () => {
    throw new Error('no answer in time');
  };
  await minutes(30, [3]);
  // A rest of five minutes after each failure: six or seven questions in half an hour, not thirty.
  assert.ok(questions.length <= 8, `${questions.length} questions`);
  assert.ok(posts.every((p) => p.attempts === 0), 'no attempt is spent on a model that is away');
  // The models are back: the work goes on, at the usual pace.
  model = (ids) => told(ids);
  await minutes(20, [3]);
  assert.ok(posts.every((p) => p.retelling), 'all are retold');
});

test('hours without the models cost one post at a time, not everybody', async () => {
  mock.timers.tick(3_600_000);
  posts = make(4, 30);
  model = () => {
    throw new Error('no answer in time');
  };
  questions.length = 0;
  await minutes(180, [4]);
  assert.ok(questions.length <= 13, `${questions.length} questions in three hours`);
  assert.ok(posts.every((p) => p.attempts === 0), 'three hours are forgiven');
  await minutes(120, [4]);
  const lost = posts.filter((p) => p.attempts >= 2).length;
  assert.ok(lost <= 5, `${lost} hits given up after five hours without the models`);
  model = (ids) => told(ids);
  await minutes(60, [4]);
  assert.equal(posts.filter((p) => !p.retelling && p.attempts < 2).length, 0, 'the rest is retold when the models are back');
});

test('a model that answers nothing to anybody is asked at the usual pace again', async () => {
  mock.timers.tick(3_600_000);
  posts = [{ id: 'warm', niche: 98, retelling: null, attempts: 0 }];
  model = (ids) => told(ids);
  await retellHits(98);
  posts = make(5, 40);
  model = () => '{"retellings": []}';
  questions.length = 0;
  await minutes(240, [5]);
  // Three posts are looked for by halves; after that every hit is asked about alone once, and a batch pays whole
  // only when each hit in it was.
  assert.ok(questions.length <= 66, `${questions.length} questions for 40 hits in four hours`);
  assert.equal(posts.filter((p) => p.attempts >= 2).length, 40);
});

test('a quota that runs out, and an answer that leaves somebody out', async () => {
  mock.timers.tick(3_600_000);
  posts = make(6, 12);
  model = () => {
    throw new QuotaError('quota');
  };
  assert.deepEqual(await retellHits(6), { retold: 0, quotaHit: true });
  assert.ok(posts.every((p) => p.attempts === 0), 'a quota costs nobody an attempt');
  mock.timers.tick(16 * 60_000);
  // One post is left out of the answer: the others are retold, and it is asked about again later, twice at most.
  model = (ids) => told(ids.filter((id) => id !== 'n6p3'));
  questions.length = 0;
  await minutes(60, [6]);
  assert.deepEqual(posts.filter((p) => !p.retelling).map((p) => `${p.id}:${p.attempts}`), ['n6p3:2']);
  assert.equal(questions.length, 2);
  quiet.mock.restore();
});
