import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Gate, RefusedVideos, refusedHere, videosOff, YouTubeRests, youtubeRestUntil, youtubeState } from '../src/clips/gate';
import { bestHeight, englishTrack } from '../src/clips/youtube';

const NO = "ERROR: [youtube] abc: Sign in to confirm you're not a bot. This helps protect our community.";

describe('downloads switched off', () => {
  it('asks for no video and goes on searching', async () => {
    let off = true;
    let asked = 0;
    const request = async () => ((asked += 1), { stderr: '' });
    const gate = new Gate(0, Date.now, null, () => off);
    await assert.rejects(gate.through(request), /без входа в аккаунт/);
    assert.equal(asked, 0);
    await gate.through(request, true);
    assert.equal(asked, 1);
    assert.equal(gate.resting(), true);
    off = false;
    await gate.through(request);
    assert.equal(asked, 2);
    assert.equal(gate.resting(), false);
  });

  it('is off until .env says "on"', () => {
    const was = process.env.YOUTUBE_DOWNLOADS;
    try {
      delete process.env.YOUTUBE_DOWNLOADS;
      assert.equal(videosOff(), true);
      assert.deepEqual(youtubeState(), { state: 'off', until: null });
      assert.equal(youtubeRestUntil(), null);
      process.env.YOUTUBE_DOWNLOADS = 'on';
      assert.equal(videosOff(), false);
      assert.notEqual(youtubeState().state, 'off');
    } finally {
      if (was === undefined) delete process.env.YOUTUBE_DOWNLOADS;
      else process.env.YOUTUBE_DOWNLOADS = was;
    }
  });
});

describe('the subtitles to take', () => {
  it('prefers the words heard in the video, then uploaded ones, never a translation', () => {
    assert.deepEqual(englishTrack({ automatic_captions: { en: [], 'en-orig': [{}] }, subtitles: { en: [{}] } }), { lang: 'en-orig', from: '--write-auto-subs' });
    assert.deepEqual(englishTrack({ automatic_captions: { en: [{}], 'de-orig': [{}] }, subtitles: { 'en-GB': [{}], de: [{}] } }), { lang: 'en-GB', from: '--write-subs' });
    assert.equal(englishTrack({ automatic_captions: { en: [{}], 'de-orig': [{}] }, subtitles: {} }), null);
    assert.equal(englishTrack({}), null);
  });
});

describe('the best picture of a video', () => {
  it('is the tallest entry that has a picture', () => {
    const page = { formats: [{ format_id: 'sb0', vcodec: 'none', height: 90 }, { vcodec: 'none', acodec: 'opus' }, { vcodec: 'avc1.4d400c', height: 144 }, { vcodec: 'vp9', height: 240 }, { vcodec: 'none', height: 1080 }] };
    assert.equal(bestHeight(page), 240);
  });

  it('is unknown when the page does not say', () => {
    for (const page of [null, {}, { formats: 'x' }, { formats: [] }, { formats: [{ vcodec: 'none', height: 90 }, null, 5] }, { formats: [{ vcodec: 'vp9' }] }]) assert.equal(bestHeight(page), null);
  });
});

describe('the door to YouTube', () => {
  it('knows a refusal of this address from trouble with one video', () => {
    assert.ok(refusedHere(NO));
    assert.ok(refusedHere('ERROR: [youtube] abc: Sign in to confirm you’re not a bot.'));
    assert.ok(refusedHere('Sign in to confirm you\uFFFDre not a bot'));
    assert.ok(refusedHere("ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests"));
    assert.ok(!refusedHere('ERROR: unable to download video data: HTTP Error 403: Forbidden'));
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

  it('goes on searching while the videos rest, until searches are refused too, also after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xdao-gate-'));
    const file = join(dir, 'rest');
    const kept = console.error;
    console.error = () => undefined;
    try {
      let now = 1_000_000_000;
      const gate = new Gate(0, () => now, file);
      const ask = (g: Gate, stderr: string, isSearch: boolean) => g.through(async () => ({ stderr }), isSearch);
      for (let i = 0; i < 3; i++) await ask(gate, NO, false);
      assert.ok(gate.resting() && !gate.searchResting());
      await ask(gate, '', true);
      await assert.rejects(ask(gate, '', false), YouTubeRests);
      // One refusal between good answers is not enough.
      for (const stderr of [NO, '', NO]) await ask(gate, stderr, true);
      assert.ok(!gate.searchResting());
      await ask(gate, NO, true);
      assert.ok(gate.searchResting());
      await assert.rejects(ask(gate, '', true), YouTubeRests);
      const restarted = new Gate(0, () => now, file);
      assert.ok(restarted.searchResting() && restarted.resting());
      now += 2 * 3_600_000;
      await ask(restarted, '', true);
    } finally {
      console.error = kept;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('goes on after a request that failed', async () => {
    const gate = new Gate(0);
    await assert.rejects(gate.through(async () => Promise.reject(new Error('no program'))));
    assert.equal((await gate.through(async () => ({ stderr: '' }))).stderr, '');
  });
});

describe('a video YouTube refused to give', () => {
  const HOUR = 3_600_000;

  it('is left alone for an hour, then asked for again', () => {
    let now = 1_000_000;
    const videos = new RefusedVideos(() => now);
    assert.equal(videos.waits('a'), false);
    assert.equal(videos.refused('a'), false);
    assert.equal(videos.waits('a'), true);
    assert.equal(videos.waits('b'), false);
    now += HOUR - 1;
    assert.equal(videos.waits('a'), true);
    now += 1;
    assert.equal(videos.waits('a'), false);
  });

  it('is given up on after the third refusal, so that the search can end', () => {
    let now = 0;
    const videos = new RefusedVideos(() => now);
    assert.equal(videos.refused('a'), false);
    now += HOUR;
    assert.equal(videos.refused('a'), false);
    now += HOUR;
    assert.equal(videos.refused('a'), true);
    // Not waited for any more: it is written down as a video that does not open.
    assert.equal(videos.waits('a'), false);
  });

  it('counts one refusal once, whoever else asked for the video at that moment, and forgets it after a day', () => {
    let now = 0;
    const videos = new RefusedVideos(() => now);
    videos.refused('a');
    assert.equal(videos.refused('a'), false);
    now += HOUR;
    assert.equal(videos.refused('a'), false); // the second
    now += HOUR;
    assert.equal(videos.refused('a'), true); // the third
    now += 24 * HOUR;
    assert.equal(videos.waits('a'), false);
    assert.equal(videos.refused('a'), false); // the first again
    assert.equal(videos.waits('a'), true);
  });

  it('starts anew once it has opened', () => {
    const videos = new RefusedVideos(() => 0);
    videos.refused('a');
    videos.refused('a');
    videos.opened('a');
    assert.equal(videos.waits('a'), false);
    assert.equal(videos.refused('a'), false);
  });
});
