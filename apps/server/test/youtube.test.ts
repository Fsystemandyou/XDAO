import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Gate, refusedHere, YouTubeRests } from '../src/clips/gate';
import { englishTrack } from '../src/clips/youtube';

const NO = "ERROR: [youtube] abc: Sign in to confirm you're not a bot. This helps protect our community.";

describe('the subtitles to take', () => {
  it('prefers the words heard in the video, then uploaded ones, never a translation', () => {
    assert.deepEqual(englishTrack({ automatic_captions: { en: [], 'en-orig': [{}] }, subtitles: { en: [{}] } }), { lang: 'en-orig', from: '--write-auto-subs' });
    assert.deepEqual(englishTrack({ automatic_captions: { en: [{}], 'de-orig': [{}] }, subtitles: { 'en-GB': [{}], de: [{}] } }), { lang: 'en-GB', from: '--write-subs' });
    assert.equal(englishTrack({ automatic_captions: { en: [{}], 'de-orig': [{}] }, subtitles: {} }), null);
    assert.equal(englishTrack({}), null);
  });
});

describe('the door to YouTube', () => {
  it('knows a refusal of this address from trouble with one video', () => {
    assert.ok(refusedHere(NO));
    assert.ok(refusedHere('ERROR: [youtube] abc: Sign in to confirm you’re not a bot.'));
    assert.ok(refusedHere('Sign in to confirm you\uFFFDre not a bot'));
    assert.ok(!refusedHere('ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.'));
    assert.ok(!refusedHere('ERROR: [youtube] abc: Join this channel to get access to members-only content'));
  });

  it('leaves YouTube alone after three refusals among the last answers, and comes back later', async () => {
    let now = 0;
    const gate = new Gate(0, () => now);
    const ask = (stderr: string) => gate.through(async () => ({ stderr }));
    for (const stderr of [NO, '', NO, '']) await ask(stderr);
    assert.ok(!gate.resting());
    const kept = console.error;
    console.error = () => undefined;
    await ask(NO).finally(() => (console.error = kept));
    assert.ok(gate.resting());
    let asked = false;
    await assert.rejects(gate.through(async () => ((asked = true), { stderr: '' })), YouTubeRests);
    assert.ok(!asked);
    now += 15 * 60_000;
    await ask('');
    assert.ok(!gate.resting());
  });

  it('rests longer when the first answers after a rest are refusals too, also after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xdao-gate-'));
    const file = join(dir, 'rest');
    const kept = console.error;
    console.error = () => undefined;
    try {
      let now = 1_000_000_000;
      const ask = (gate: Gate, stderr: string) => gate.through(async () => ({ stderr }));
      const first = new Gate(0, () => now, file);
      for (let i = 0; i < 3; i++) await ask(first, NO);
      const restarted = new Gate(0, () => now, file);
      assert.ok(restarted.resting());
      now += 15 * 60_000;
      assert.ok(!restarted.resting());
      await ask(restarted, NO);
      assert.ok(!restarted.resting());
      await ask(restarted, NO);
      now += 29 * 60_000;
      assert.ok(restarted.resting());
      now += 60_000;
      // One good answer, and it takes three refusals again.
      for (const stderr of ['', NO, NO]) await ask(restarted, stderr);
      assert.ok(!restarted.resting());
    } finally {
      console.error = kept;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts requests apart from one another, in the order they came', async () => {
    const gate = new Gate(100);
    const started: number[] = [];
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => gate.through(async () => (started.push(Date.now()), order.push(n), { stderr: '' }))));
    assert.deepEqual(order, [1, 2, 3]);
    // A busy machine may start the first one late, so the gaps are allowed to be half as long.
    assert.ok(started[1]! - started[0]! >= 50 && started[2]! - started[1]! >= 50);
  });

  it('asks less often after a refusal', async () => {
    const gate = new Gate(60);
    const started: number[] = [];
    const ask = (stderr: string) => gate.through(async () => (started.push(Date.now()), { stderr }));
    await ask(NO);
    await ask('');
    await ask('');
    // The first pause was set before the refusal came, the second one is nearly twice as long.
    assert.ok(started[2]! - started[1]! >= 90);
  });

  it('goes on after a request that failed', async () => {
    const gate = new Gate(0);
    await assert.rejects(gate.through(async () => Promise.reject(new Error('no program'))));
    assert.equal((await gate.through(async () => ({ stderr: '' }))).stderr, '');
  });
});
