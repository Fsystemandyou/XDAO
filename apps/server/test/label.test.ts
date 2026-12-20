/**
 * A dry run of the labelling of posts: the real loop, with stand-ins for the model and the database, so nothing is
 * asked for money. It holds what three readings of the code found broken in it one after another: a post the model
 * will not answer about is found by halves and pays alone; a model that answers nothing to anybody does not cost
 * several questions a post; hours without the models do not leave every waiting post unlabelled for good; and one
 * post that brings the call down does not take its neighbours with it.
 * Needs node's --experimental-test-module-mocks (see "test" in the root package.json).
 */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const src = (p: string) => new URL(`../src/${p}`, import.meta.url).href;

interface Post { id: string; niche: number; labeled: boolean; attempts: number }
/** The newest first, as the panel asks. */
let posts: Post[] = [];
/** What the model does with the posts it is asked about: an answer, or a thrown failure. */
let model: (ids: string[]) => string = () => '{}';
const questions: string[][] = [];
let lastAsked: string[] = [];
/** The tool that answers other work of the panel meanwhile, if any does. */
let othersAnswer: string | false = false;
class QuotaError extends Error {}
const { noteAnswer, noteFailure } = await import(src('llm/blame.ts'));

const labels = (ids: string[]) => JSON.stringify({ labels: ids.map((id) => ({ post_id: id, hero_name: 'Somebody', hero_descriptor: 'a person', category: 'a', involves_minor: false })) });

const query = async (sql: string, params: unknown[] = []) => {
  if (/^select slug, name, tone from categories/.test(sql)) return { rows: [{ slug: 'a', name: 'A', tone: 'warm' }], rowCount: 1 };
  if (/^\s*select id, author_handle/.test(sql)) {
    const [niche, most, limit, only] = params as [number, number, number, string[] | null];
    const rows = posts.filter((p) => p.niche === niche && !p.labeled && p.attempts < most && (!only || only.includes(p.id))).slice(0, limit);
    return { rows: rows.map((p) => ({ id: p.id, author_handle: 'someone', text: `The text of ${p.id}`, text_cut: false })), rowCount: rows.length };
  }
  const ids = params[0] as string[];
  if (/label_attempts \+ 1/.test(sql)) {
    for (const p of posts) if (ids.includes(p.id)) p.attempts++;
    lastAsked = ids;
  } else if (/label_attempts - 1/.test(sql)) {
    for (const p of posts) if (ids.includes(p.id)) p.attempts = Math.max(0, p.attempts - 1);
  } else if (/with existing as/.test(sql)) return { rows: [{ id: 1 }], rowCount: 1 };
  else if (/update heroes/.test(sql)) return { rows: [], rowCount: 1 };
  else if (/update x_posts\s+set hero_id/.test(sql)) {
    const post = posts.find((p) => p.id === params[0]);
    if (post) post.labeled = true;
  } else throw new Error(`a question the stand-in does not know: ${sql}`);
  return { rows: [], rowCount: 1 };
};
mock.module(src('db.ts'), { namedExports: { pool: { query }, withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn({ query }) } });
mock.module(src('llm/index.ts'), {
  namedExports: {
    QuotaError,
    generateJson: async () => {
      questions.push(lastAsked);
      let text: string;
      try {
        text = model(lastAsked);
      } catch (err) {
        if (!(err instanceof QuotaError)) noteFailure('label_posts', 'first-tool'); // as the real one does
        throw err;
      }
      noteAnswer('first-tool'); // as the real one does on every answer
      return { text };
    },
  },
});

mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 18, 3) });
const { labelPending } = await import(src('collect/labeler.ts'));
mock.method(console, 'error', () => undefined);

const make = (niche: number, n: number): Post[] => Array.from({ length: n }, (_, i) => ({ id: `n${niche}p${i}`, niche, labeled: false, attempts: 0 }));
/** The dispatcher's minutes: every niche is asked once a minute. */
const minutes = async (n: number, niches: number[], each?: ((i: number) => void) | null, stepMs = 60_000) => {
  for (let i = 0; i < n; i++) {
    each?.(i);
    for (const niche of niches) await labelPending(niche).catch(() => undefined);
    mock.timers.tick(1);
    if (othersAnswer) noteAnswer(othersAnswer);
    mock.timers.tick(stepMs - 1);
  }
};
/** A new scene: an hour later, so that nothing rests any more, and after an answer, so that nothing is remembered. */
const scene = async (p: Post[]) => {
  mock.timers.tick(3_600_000);
  posts = [{ id: 'warm', niche: 99, labeled: false, attempts: 0 }];
  model = labels;
  await labelPending(99);
  posts = p;
  questions.length = 0;
  othersAnswer = false;
};
const givenUp = () => posts.filter((p) => !p.labeled && p.attempts >= 3).map((p) => p.id);

test('a post the model will not answer about is found by halves and pays alone, while posts keep coming', async () => {
  await scene([...make(1, 60), ...make(2, 25)]);
  const bad = 'n1p7';
  model = (ids) => (ids.includes(bad) ? 'I cannot help with that.' : labels(ids));
  let n = 0;
  await minutes(30, [1, 2], (i) => {
    if (i < 20) posts.unshift({ id: `n1new${n++}`, niche: 1, labeled: false, attempts: 0 }, { id: `n1new${n++}`, niche: 1, labeled: false, attempts: 0 });
  });
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), [`${bad}:3`]);
  const wasted = questions.filter((q) => q.includes(bad)).length;
  assert.ok(wasted <= 9, `${wasted} questions with nothing in the answer`);
  assert.ok(questions.every((q) => new Set(q.map((id) => id.slice(0, 2))).size === 1), 'no question mixes two niches');
});

test('a model that answers nothing to anybody costs a question a post and a few more, not several a post', async () => {
  await scene(make(1, 50));
  model = () => '{"labels": []}';
  await minutes(240, [1]);
  // Three posts are looked for by halves; after that every post is asked about alone once, and a batch pays whole
  // only when each post in it was: fifty questions for fifty posts and a few for the batches.
  assert.ok(questions.length <= 80, `${questions.length} questions for 50 posts`);
  assert.equal(givenUp().length, 50);

  // The same with a dispatcher whose minute takes three: what was found does not grow old on the way.
  await scene(make(1, 50));
  model = () => '{"labels": []}';
  await minutes(120, [1], null, 180_000);
  assert.ok(questions.length <= 80, `${questions.length} questions for 50 posts at a slow pace`);
});

test('a post the model does answer about never pays for its neighbours, however many of them are refused', async () => {
  let seed = 7;
  const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (const rate of [0.1, 0.3, 0.5, 0.8]) {
    for (let run = 0; run < 6; run++) {
      await scene(make(1, 60));
      const bad = new Set(posts.filter(() => rnd() < rate).map((p) => p.id));
      model = (ids) => (ids.some((id) => bad.has(id)) ? 'no' : labels(ids));
      await minutes(400, [1]);
      assert.deepEqual(posts.filter((p) => !p.labeled && !bad.has(p.id)).map((p) => p.id), [], `${Math.round(rate * 100)}% refused, run ${run}`);
      assert.equal(posts.filter((p) => !p.labeled && p.attempts < 3).length, 0, 'nobody is left waiting');
    }
  }

  // A queue nobody is answered about, and good posts that come while it is being given up.
  for (const [old, late, after] of [[25, 19, 31], [25, 3, 12], [40, 9, 51], [8, 2, 5]] as const) {
    await scene(make(2, old));
    model = (ids) => (ids.some((id) => id.startsWith('n2')) ? 'no' : labels(ids));
    await minutes(after, [2]);
    posts = [...Array.from({ length: late }, (_, i) => ({ id: `late${i}`, niche: 2, labeled: false, attempts: 0 })), ...posts];
    await minutes(240, [2]);
    assert.deepEqual(posts.filter((p) => !p.labeled && p.id.startsWith('late')).map((p) => p.id), [], `${late} posts that came ${after} minutes into a queue of ${old}`);
  }
});

test('several posts of one refused story at the head of the queue do not make the others pay', async () => {
  const bad = new Set(['n1p0', 'n1p1', 'n1p2', 'n1p37']);
  await scene(make(1, 50));
  model = (ids) => (ids.some((id) => bad.has(id)) ? 'I cannot help with that.' : labels(ids));
  await minutes(60, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), [...bad].map((id) => `${id}:3`));

  // Also with more of them, further down the queue.
  const more = new Set(['n1p0', 'n1p1', 'n1p2', 'n1p10', 'n1p27']);
  await scene(make(1, 40));
  model = (ids) => (ids.some((id) => more.has(id)) ? 'I cannot help with that.' : labels(ids));
  await minutes(80, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), [...more].map((id) => `${id}:3`));

  // And with six, spread over the newest, the middle and the oldest of the queue.
  const many = new Set(['n1p0', 'n1p1', 'n1p2', 'n1p10', 'n1p15', 'n1p27']);
  await scene(make(1, 40));
  model = (ids) => (ids.some((id) => many.has(id)) ? 'I cannot help with that.' : labels(ids));
  await minutes(90, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), [...many].map((id) => `${id}:3`));

  // And when a queue nobody was answered about is followed, soon after, by a new one with a few refused posts:
  // what was found about the old queue is not carried over to the new.
  for (const old of [7, 8, 30]) {
    await scene(make(2, old));
    model = () => 'no';
    await minutes(45, [2]);
    const refused = new Set(['n1p24', 'n1p12', 'n1p5']);
    posts = make(1, 25);
    model = (ids) => (ids.some((id) => refused.has(id) || id.startsWith('n2')) ? 'no' : labels(ids));
    await minutes(60, [1]);
    assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => p.id).sort(), [...refused].sort(), `after a queue of ${old}`);
  }

  // And when refused posts came one by one, twenty minutes apart, before a batch with one more of them.
  await scene([]);
  model = (ids) => (ids.some((id) => id.startsWith('bad')) ? 'no' : labels(ids));
  for (const id of ['bad1', 'bad2', 'bad3', 'bad4']) {
    posts = [{ id, niche: 1, labeled: false, attempts: 0 }];
    await minutes(20, [1]);
  }
  posts = [...make(1, 24), { id: 'bad5', niche: 1, labeled: false, attempts: 0 }];
  await minutes(20, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), ['bad5:3']);
});

test('hours without the models do not leave the waiting posts unlabelled for good', async () => {
  await scene(make(1, 30));
  model = () => {
    throw new Error('no answer in time');
  };
  await minutes(90, [1]);
  assert.ok(questions.length <= 19, `${questions.length} questions in an hour and a half: a rest after each`);
  assert.deepEqual(givenUp(), []);
  await minutes(150, [1]);
  // Before, all thirty were given up within minutes of the first hour's end. Now one at a time, by halves.
  assert.ok(givenUp().length <= 5, `${givenUp().length} posts given up after four hours without the models`);
  model = labels;
  await minutes(12, [1]);
  assert.equal(posts.filter((p) => !p.labeled && p.attempts < 3).length, 0, 'the rest is labelled when the models are back');
});

test('one post that brings the call down does not take its neighbours with it', async () => {
  await scene(make(1, 60));
  const bad = 'n1p7';
  model = (ids) => {
    if (ids.includes(bad)) throw new Error('the tool fell');
    return labels(ids);
  };
  othersAnswer = 'first-tool';
  await minutes(40, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), [`${bad}:3`]);
});

test('the labelling tool away for hours is not blamed on the posts because another tool answers', async () => {
  await scene(make(1, 100));
  model = () => {
    throw new Error('no answer in time');
  };
  othersAnswer = 'second-tool';
  await minutes(60, [1]);
  assert.ok(questions.length <= 13, `${questions.length} questions in an hour`);
  assert.ok(posts.every((p) => p.attempts === 0), 'the first hour is forgiven');
  await minutes(420, [1]);
  assert.ok(questions.length <= 100, `${questions.length} questions in eight hours`);
  assert.ok(givenUp().length <= 12, `${givenUp().length} of 100 posts given up in eight hours`);
});

test('posts found to blame long ago do not make a batch pay whole', async () => {
  await scene([]);
  model = (ids) => (ids.some((id) => id.startsWith('bad')) ? 'no' : labels(ids));
  // Three refused posts, each alone in the queue, an hour apart.
  for (const id of ['bad1', 'bad2', 'bad3']) {
    posts = [{ id, niche: 1, labeled: false, attempts: 0 }];
    await minutes(5, [1]);
    mock.timers.tick(3_600_000);
  }
  posts = [...make(1, 24), { id: 'bad4', niche: 1, labeled: false, attempts: 0 }];
  await minutes(15, [1]);
  assert.deepEqual(posts.filter((p) => !p.labeled).map((p) => `${p.id}:${p.attempts}`), ['bad4:3']);
});

test('a quota that runs out in the middle costs nobody an attempt', async () => {
  await scene(make(1, 25));
  model = () => 'nothing';
  await minutes(1, [1]);
  model = () => {
    throw new QuotaError('quota');
  };
  await minutes(10, [1]);
  assert.ok(posts.every((p) => p.attempts === 0));
  model = labels;
  await minutes(5, [1]);
  assert.ok(posts.every((p) => p.labeled));
});
