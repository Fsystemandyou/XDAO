/**
 * A dry run of a thread's search round: the models, the web, Wikidata and the database are stand-ins, nothing real
 * is asked. It holds the rules that cost money when they break: the agents (ten times the price of the panel's own
 * search) go out only when the own search cannot serve, in two waves, and the second wave stays home when the first
 * has brought enough or the operator has stopped the thread; a round made anew after a used-up quota does not pay
 * for the own search again. Needs node's --experimental-test-module-mocks (see "test" in the root package.json).
 */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const src = (p: string) => new URL(`../src/${p}`, import.meta.url).href;

// ---- the stand-ins ----
const calls: string[] = [];
/** What each agent was asked, in the order they went out. */
const prompts: string[] = [];
const stored: { name: string; status: string; round: number }[] = [];
const thread = { status: 'searching', searched: [] as string[] };
/** What the own search answers: a list, null ("cannot serve"), or a thrown quota. */
let own: (() => unknown) | null = null;
/** What each agent answers, by the order of the call. */
let agent: (n: number) => unknown = () => ({ candidates: [] });
let agentCalls = 0;
/** Called when a wave of agents has been stored: the operator may stop the thread here. */
let afterStore: () => void = () => undefined;

class QuotaError extends Error {}
const person = (name: string, year = 2015) => ({
  name,
  story: `${name} did something in ${year}.`,
  year_public: year,
  counterpart: null,
  involves_minor: false,
  sources: [{ url: `https://example.com/${encodeURIComponent(name)}/1`, title: 'one' }, { url: `https://example.org/${encodeURIComponent(name)}/2`, title: 'two' }],
});
const found = (name: string, year = 2015) => ({ name, story: `${name} did something in ${year}.`, yearPublic: year, counterpart: null, involvesMinor: false, sources: person(name).sources, period: '2015–2019' });

mock.module(src('db.ts'), {
  namedExports: {
    pool: {
      query: async (sql: string, params: unknown[] = []) => {
        if (/select name, round, bool_or/.test(sql)) {
          const groups = new Map<string, { name: string; round: number; ok: boolean }>();
          for (const c of stored) {
            const g = groups.get(`${c.name}:${c.round}`) ?? { name: c.name, round: c.round, ok: false };
            g.ok ||= c.status === 'accepted';
            groups.set(`${c.name}:${c.round}`, g);
          }
          return { rows: [...groups.values()], rowCount: groups.size };
        }
        if (/select 1 from threads where id = \$1 and status = 'searching'/.test(sql)) return { rows: [], rowCount: thread.status === 'searching' ? 1 : 0 };
        if (/update threads set searched/.test(sql)) thread.searched.push(...(params[1] as string[]));
        if (/insert into candidates/.test(sql)) {
          stored.push({ name: String(params[2]), status: String(params[8]), round: Number(params[6]) });
          afterStore();
          return { rows: [{ id: stored.length }], rowCount: 1 };
        }
        if (/select max\(posted_at\) as last/.test(sql)) return { rows: [{ last: null }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
    },
  },
});
mock.module(src('enrich/identity.ts'), {
  namedExports: {
    whoIsWho: async (list: unknown[]) => list.map(() => ({ entity: null })),
    heroFor: async (name: string) => ({ id: name.length, birthYear: 1970, fame: 90, checked: true }),
  },
});
mock.module(src('llm/index.ts'), {
  namedExports: {
    QuotaError,
    generateSearchJson: async (prompt: string) => {
      calls.push('agent');
      prompts.push(prompt);
      const answer = agent(agentCalls++);
      if (answer instanceof Error) throw answer;
      return { text: JSON.stringify(answer), provider: 'stand-in' };
    },
  },
});
mock.module(src('threads/leads.ts'), {
  namedExports: {
    searchByLeads: async () => {
      calls.push('own');
      return own!();
    },
  },
});

const { runSearchRound } = await import(src('threads/search.ts'));
const { searchPeriods, agentWaves, THREAD_MAX_ROUNDS } = await import('@xdao/shared');
const waves = agentWaves(searchPeriods(new Date(), 2000)).map((w: unknown[]) => w.length);
const plot = { plot: 'звезде недоплатили', shockType: null, antagonist: null, heroRole: null, searchTemplate: 'star underpaid', mustHave: ['a', 'b'], levels: [] };
let nextId = 100;
const ctx = (round = 1) => ({ id: nextId, nicheId: 1, mode: 'same_plot', round, sourcePostId: null, heroName: null, plot, minStoryYear: 2000, repeatWindowDays: 30, minFame: 10 });
const fresh = () => {
  nextId++;
  calls.length = 0;
  stored.length = 0;
  agentCalls = 0;
  Object.assign(thread, { status: 'searching', searched: [] });
  afterStore = () => undefined;
};
const count = (what: string) => calls.filter((c) => c === what).length;

test('the own search serves the round: no agent is sent', async () => {
  fresh();
  own = () => ['A One', 'B Two', 'C Three', 'D Four', 'E Five'].map((n) => found(n));
  const result = await runSearchRound(ctx());
  assert.deepEqual(result, { found: 5, accepted: 5, quotaHit: false });
  assert.equal(count('agent'), 0);
  assert.deepEqual(thread.searched, [plot.plot]);
});

test('the own search cannot serve: the agents go in two waves, and the second stays home when the first has brought enough', async () => {
  assert.equal(waves.length, 2, 'the periods are split into two waves');
  fresh();
  own = () => null;
  // Every agent of the first wave brings three people of its own: more than the five a thread needs.
  agent = (n) => ({ candidates: [0, 1, 2].map((i) => person(`Agent${n} Hero${i}`)) });
  const result = await runSearchRound(ctx());
  assert.equal(count('agent'), waves[0]);
  assert.equal(result.accepted, waves[0]! * 3);
  assert.equal(result.quotaHit, false);
});

test('the first wave brought too few: the second goes out, and is not told to look for the same people', async () => {
  fresh();
  own = () => null;
  agent = (n) => ({ candidates: n === 0 ? [person('Only One')] : [] });
  prompts.length = 0;
  const result = await runSearchRound(ctx());
  assert.equal(count('agent'), waves[0]! + waves[1]!);
  assert.equal(result.accepted, 1);
  // The first wave did not know the name; every agent of the second is told not to bring it again.
  assert.ok(prompts.slice(0, waves[0]).every((p) => !p.includes('Only One')));
  assert.ok(prompts.slice(waves[0]).length > 0 && prompts.slice(waves[0]).every((p) => p.includes('Only One')));
});

test('the operator stops the thread during the first wave: the second is not paid for', async () => {
  fresh();
  own = () => null;
  agent = (n) => ({ candidates: n === 0 ? [person('Only One')] : [] });
  afterStore = () => (thread.status = 'stopped');
  await runSearchRound(ctx());
  assert.equal(count('agent'), waves[0]);
});

test('the quota of the agents is used up and nobody is found: the round is to be made anew, and the own search is not paid for twice', async () => {
  fresh();
  own = () => null;
  agent = () => new QuotaError('quota');
  const first = await runSearchRound(ctx());
  assert.equal(first.quotaHit, true);
  assert.deepEqual(thread.searched, [], 'a round to be made anew is not written down as searched');
  assert.equal(count('own'), 1);

  // A minute later, the same round of the same thread.
  agent = (n) => ({ candidates: [person(`Late${n} Hero`)] });
  const again = await runSearchRound(ctx());
  assert.equal(again.quotaHit, false);
  assert.equal(count('own'), 1, 'the own search was not made again');
  assert.ok(again.accepted > 0);
});

test('the own search hits its quota: it is asked again when the round is made anew', async () => {
  fresh();
  own = () => {
    throw new QuotaError('quota');
  };
  const first = await runSearchRound(ctx());
  assert.equal(first.quotaHit, true);
  assert.equal(count('agent'), 0);
  own = () => [found('A One')];
  const again = await runSearchRound(ctx());
  assert.equal(count('own'), 2);
  assert.deepEqual(again, { found: 1, accepted: 1, quotaHit: false });
});

test('the last round found too few with the own search: only then do the agents go out after it', async () => {
  fresh();
  own = () => [found('A One')];
  agent = () => ({ candidates: [] });
  await runSearchRound(ctx(1));
  assert.equal(count('agent'), 0, 'not the last round: the next one widens the pattern instead');

  calls.length = 0;
  thread.searched.length = 0;
  own = () => [found('B Two')];
  await runSearchRound(ctx(THREAD_MAX_ROUNDS));
  // The pattern has one width only, and the own search has just been through it: it is not paid for a second time.
  assert.equal(count('own'), 0);
  assert.equal(count('agent'), waves[0]! + waves[1]!);
  assert.deepEqual(thread.searched, [plot.plot], 'what the agents looked for is written down, once');
});

test('people the filters turn down do not count as found heroes', async () => {
  fresh();
  own = () => [found('Old Story', 1985), { ...found('No Sources'), sources: [] }, { ...found('A Child'), involvesMinor: true }, found('Good One')];
  const result = await runSearchRound(ctx());
  assert.deepEqual(result, { found: 4, accepted: 1, quotaHit: false });
  assert.deepEqual(stored.map((c) => c.status), ['rejected', 'rejected', 'rejected', 'accepted']);
});
