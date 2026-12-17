import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderChain, resetIn, type ChainEvent } from '../src/llm/chain';
import { QuotaError } from '../src/llm/cli';

const ok = (name: string, text = name) => ({ name, generate: async () => text });
const failing = (name: string, err: Error) => ({
  name,
  generate: async (): Promise<string> => {
    throw err;
  },
});

describe('order of the AI tools', () => {
  it('uses the first tool that answers', async () => {
    const chain = new ProviderChain([ok('gemini'), ok('claude')], 60_000);
    assert.deepEqual(await chain.generate('q'), { text: 'gemini', provider: 'gemini' });
  });

  it('moves on when a tool is out of quota and lets it rest', async () => {
    let now = 0;
    const events: ChainEvent[] = [];
    const chain = new ProviderChain([failing('gemini', new QuotaError('quota')), ok('claude')], 60_000, (e) => events.push(e), () => now);
    assert.equal((await chain.generate('q')).provider, 'claude');
    assert.equal((await chain.generate('q')).provider, 'claude');
    // gemini was asked once, then left alone.
    assert.deepEqual(events.map((e) => `${e.provider}:${e.status}`), ['gemini:quota', 'claude:ok', 'claude:ok']);
    now = 61_000;
    await chain.generate('q');
    assert.equal(events.filter((e) => e.provider === 'gemini').length, 2);
  });

  it('believes the tool about when the quota comes back, but not for longer than six hours', async () => {
    assert.equal(resetIn('Individual quota reached. Resets in 149h41m10s.'), (149 * 3600 + 41 * 60 + 10) * 1000);
    assert.equal(resetIn('resets in 45s'), 45_000);
    for (const silent of ['quota reached', 'Resets in a while', 'Resets in 0s']) assert.equal(resetIn(silent), null);
    let now = 0;
    const events: ChainEvent[] = [];
    const chain = new ProviderChain([failing('gemini', new QuotaError('Resets in 149h')), ok('claude')], 60_000, (e) => events.push(e), () => now);
    const asked = () => events.filter((e) => e.provider === 'gemini').length;
    for (now of [0, 5 * 3_600_000, 6 * 3_600_000 + 1]) await chain.generate('q');
    assert.equal(asked(), 2);
  });

  it('shares the rest between chains that call the same tool, and remembers it after a restart', async () => {
    const resting = new Map<string, number>();
    const asked: string[] = [];
    const gemini = { name: 'gemini', quotaKey: 'agy', generate: async (): Promise<string> => { asked.push('gemini'); throw new QuotaError('Resets in 149h'); } };
    const make = (map: Map<string, number>, now: () => number) => new ProviderChain([gemini, ok('claude')], 60_000, () => undefined, now, false, map);
    await make(resting, () => 0).generate('q');
    await make(resting, () => 1000).generate('q');
    assert.equal(asked.length, 1);
    const later = make(new Map(), () => 5 * 3_600_000);
    later.recall('gemini', 'Resets in 149h', 0);
    await later.generate('q');
    assert.equal(asked.length, 1);
    const muchLater = make(new Map(), () => 7 * 3_600_000);
    muchLater.recall('gemini', 'Resets in 149h', 0);
    await muchLater.generate('q');
    assert.equal(asked.length, 2);
  });

  it("does not spend the second tool on the first one's faults", async () => {
    const events: ChainEvent[] = [];
    const chain = new ProviderChain([failing('gemini', new Error('нет ответа за 180 с.')), ok('claude')], 60_000, (e) => events.push(e));
    await assert.rejects(chain.generate('q'), /нет ответа/);
    assert.deepEqual(events.map((e) => `${e.provider}:${e.status}`), ['gemini:error']);
  });

  it('moves on after a fault only when asked to, without resting the tool', async () => {
    const events: ChainEvent[] = [];
    const chain = new ProviderChain(
      [failing('gemini', new Error('нет ответа за 180 с.')), ok('claude')],
      60_000,
      (e) => events.push(e),
      Date.now,
      true,
    );
    assert.equal((await chain.generate('q')).provider, 'claude');
    await chain.generate('q');
    assert.deepEqual(events.map((e) => `${e.provider}:${e.status}`), ['gemini:error', 'claude:ok', 'gemini:error', 'claude:ok']);
  });

  it('reports the failure when nobody answered, and quota only when everyone is out of it', async () => {
    const broken = new ProviderChain([failing('gemini', new QuotaError('quota')), failing('claude', new Error('not logged in'))], 60_000);
    await assert.rejects(broken.generate('q'), (e: Error) => !(e instanceof QuotaError) && /not logged in/.test(e.message));
    const empty = new ProviderChain([failing('gemini', new QuotaError('q1')), failing('claude', new QuotaError('q2'))], 60_000);
    await assert.rejects(empty.generate('q'), QuotaError);
    await assert.rejects(empty.generate('q'), QuotaError); // both resting now
  });
});
