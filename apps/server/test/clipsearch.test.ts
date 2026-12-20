/**
 * A dry run of the clip search: YouTube, the models and the database are stand-ins, nothing real is asked.
 * It holds the rules that cost money when they break: a hero whose video YouTube did not give is put off without
 * a counted attempt, the search of the web is paid for once, a stopped thread pays for nothing more.
 * Needs node's --experimental-test-module-mocks (see "test" in the root package.json).
 */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// These tests are about the search with downloads, which is switched off unless .env says so.
process.env.YOUTUBE_DOWNLOADS = 'on';
const src = (p: string) => new URL(`../src/${p}`, import.meta.url).href;
const BOT = 'yt-dlp: ERROR: [youtube] x: Sign in to confirm you’re not a bot.';

// ---- the stand-ins ----
const calls: string[] = [];
const clips: { candidate_id: number; youtube_id: string; reason: string | null; verdict: string; created_at: Date }[] = [];
/** candidates.found_videos: what is left of a search after a restart. */
type Written = { at: number; action: string | null; web: boolean; done: boolean; videos: { youtubeId: string; title: string | null; why: string | null }[] };
let written: Written | null = null;
const kept = () => written as Written | null;
const candidate = { clip_attempts: 0, clip_state: 'pending', clip_note: null as string | null, stopped: false };
let clock = Date.UTC(2026, 11, 18, 3, 0, 0);
Date.now = () => clock;
/** What YouTube does with each video: 'ok' gives subtitles, 'bot' refuses. */
const tube: Record<string, 'ok' | 'bot'> = {};
let webAnswer: string[] = [];
let ownLength: number | null = null;
let said: { startS: number; endS: number; text: string }[] = [];
let momentAnswer: object = { found: false };
let saved: unknown[] = [];
/** How long opening one video takes: time goes on inside one visit too. */
let opening = 0;

mock.module(src('db.ts'), {
  namedExports: {
    pool: {
      query: async (sql: string, params: unknown[] = []) => {
        if (/select youtube_id, reason, created_at as at from clips/.test(sql)) return { rows: clips.map((c) => ({ youtube_id: c.youtube_id, reason: c.reason, at: c.created_at })), rowCount: clips.length };
        if (/select youtube_id as "youtubeId", title, reason from clips/.test(sql)) return { rows: clips.map((c) => ({ youtubeId: c.youtube_id, title: 't', reason: c.reason })), rowCount: clips.length };
        if (/select id, file_state, file_note, reason from clips/.test(sql)) return { rows: [{ id: 1, file_state: 'ready', file_note: null, reason: null }], rowCount: 1 };
        if (/insert into clips/.test(sql)) {
          saved = params;
          clips.push({ candidate_id: 1, youtube_id: String(params[1]), reason: (params[9] as string) ?? null, verdict: String(params[8]), created_at: new Date(clock) });
          return { rows: [{ id: clips.length }], rowCount: 1 };
        }
        if (/select found_videos from candidates/.test(sql)) return { rows: [{ found_videos: written }], rowCount: 1 };
        if (/set found_videos = \$2/.test(sql)) written = JSON.parse(String(params[1]));
        else if (/set found_videos = found_videos \|\|/.test(sql)) written = written && { ...written, done: true };
        if (/clip_attempts = clip_attempts \+ 1/.test(sql)) candidate.clip_attempts++;
        else if (/clip_attempts = greatest\(clip_attempts - 1/.test(sql)) candidate.clip_attempts = Math.max(candidate.clip_attempts - 1, 0);
        else if (/set clip_note = 'YouTube пока/.test(sql)) candidate.clip_note = 'YouTube пока…';
        else if (/set clip_state = \$2, clip_note = \$3/.test(sql)) [candidate.clip_state, candidate.clip_note] = [String(params[1]), params[2] as string | null];
        else if (/set clip_state = case when clip_attempts >= \$2/.test(sql)) {
          if (candidate.clip_attempts >= Number(params[1])) candidate.clip_state = 'error';
          candidate.clip_note = String(params[2]);
        } else if (/t\.stopped_at is not null/.test(sql)) return { rows: [], rowCount: candidate.stopped ? 1 : 0 };
        return { rows: [], rowCount: 1 };
      },
    },
  },
});
class QuotaError extends Error {}
mock.module(src('llm/index.ts'), {
  namedExports: {
    QuotaError,
    visionConfigured: () => false,
    generateJson: async (_p: string, _s: unknown, purpose: string) => {
      calls.push(purpose);
      if (purpose === 'video_queries') return { text: JSON.stringify({ queries: ['q one'] }) };
      if (purpose === 'video_pick') return { text: JSON.stringify({ ids: ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'] }) };
      return { text: JSON.stringify(momentAnswer) }; // clip_moment: nothing fits, unless a test says otherwise
    },
    generateSearchJson: async (_p: string, _s: unknown, purpose: string) => {
      calls.push(purpose);
      clock += opening * 30; // a search of the web takes a minute
      return { text: JSON.stringify({ videos: webAnswer.map((id) => ({ url: `https://www.youtube.com/watch?v=${id}` })) }) };
    },
  },
});
mock.module(src('clips/speech.ts'), { namedExports: { canHear: () => true, hear: async () => ({ language: 'en', segments: said }), HEAR_MAX_S: 1800 } });
mock.module(src('clips/cutter.ts'), { namedExports: { ownLength: async () => ownLength, prepareClipFile: async () => ({ state: 'ready' }) } });
mock.module(src('clips/look.ts'), { namedExports: { lookForAction: async () => { throw new Error('nobody looks here'); } } });
mock.module(src('clips/youtube.ts'), {
  namedExports: {
    knownHeight: async () => null,
    videoInfo: async (id: string) => ({ title: `video ${id}`, channel: 'ch' }),
    searchYouTube: async () => {
      calls.push('yt-search');
      return ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'].map((youtubeId) => ({ youtubeId, title: youtubeId, channel: 'ch', durationS: 300 }));
    },
    subtitles: async (id: string) => {
      calls.push(`open ${id.slice(-2)}`);
      clock += opening;
      if (tube[id] === 'bot') throw new Error(BOT);
      return [{ startS: 0, endS: 30, text: 'some words' }];
    },
  },
});

const { processClip, listVideos, findAnotherClip, clipFromLink, clipFromFile } = await import(src('clips/finder.ts'));
const hero = { candidateId: 1, heroName: 'Some Hero', story: 'история', counterpart: null };
const since = (n: number) => calls.splice(0, n === -1 ? calls.length : n);
const HOUR = 3_600_000;

test('a thread: one video is not given, the hero is put off, comes back, and the web is searched once', async () => {
  Object.assign(tube, { aaaaaaaaaa1: 'ok', aaaaaaaaaa2: 'bot', aaaaaaaaaa3: 'ok' });

  // 1. Two videos open and do not fit, one is refused: no search of the web, no attempt counted.
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), ['video_queries', 'yt-search', 'yt-search', 'video_pick', 'open a1', 'clip_moment', 'open a2', 'open a3', 'clip_moment']);
  assert.equal(candidate.clip_attempts, 0);
  assert.equal(candidate.clip_state, 'pending');
  assert.equal(candidate.clip_note, 'YouTube пока…');
  assert.equal(clips.length, 2); // the refused one is not written down as tried

  // 2. Twenty minutes later: nothing is asked of anybody.
  clock += 20 * 60_000;
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), []);

  // 3. An hour later the video is refused again: only it is asked for.
  clock += HOUR;
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), ['open a2']);

  // 4. Another hour: it opens and does not fit. Now the web is searched; its video is refused; the hero is put off again.
  clock += HOUR;
  tube.aaaaaaaaaa2 = 'ok';
  webAnswer = ['bbbbbbbbbb1'];
  tube.bbbbbbbbbb1 = 'bot';
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), ['open a2', 'clip_moment', 'video_web', 'open b1']);

  // 5. Twenty minutes later: nothing asked, and above all no second search of the web.
  clock += 20 * 60_000;
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), []);

  // 6. The web's video is refused twice more, an hour apart: it is given up on, and the search ends with "nothing fits".
  clock += HOUR;
  assert.equal(await processClip(hero), 'put-off');
  assert.deepEqual(since(-1), ['open b1']);
  clock += HOUR;
  assert.equal(await processClip(hero), 'done');
  assert.deepEqual(since(-1), ['open b1']);
  assert.equal(candidate.clip_state, 'none');
  assert.equal(candidate.clip_attempts, 1);
  assert.match(clips.at(-1)!.reason ?? '', /^Ролик не открылся\. YouTube несколько раз/);
});

test('a stopped thread pays for nothing more', async () => {
  clips.length = 0;
  Object.assign(candidate, { clip_attempts: 0, clip_state: 'pending', clip_note: null, stopped: false });
  for (const id of Object.keys(tube)) tube[id] = 'ok';
  clock += 30 * HOUR;
  const first = processClip({ ...hero, candidateId: 2 });
  candidate.stopped = true; // stopped while the first questions are out
  assert.equal(await first, 'dropped');
  const made = since(-1);
  assert.ok(!made.includes('video_web') && !made.some((c) => c.startsWith('open')), made.join(', '));
  assert.equal(candidate.clip_attempts, 0);
  assert.equal(candidate.clip_state, 'pending');
});

test('the operator asks for another clip: one waiting video does not put him off for hours', async () => {
  clips.length = 0;
  Object.assign(candidate, { clip_attempts: 0, clip_state: 'pending', clip_note: null, stopped: false });
  clock += 30 * HOUR;
  Object.assign(tube, { aaaaaaaaaa1: 'ok', aaaaaaaaaa2: 'bot', aaaaaaaaaa3: 'ok', bbbbbbbbbb1: 'ok' });
  webAnswer = ['bbbbbbbbbb1'];
  await assert.rejects(findAnotherClip({ ...hero, candidateId: 3, byHand: true }), /часть роликов YouTube сейчас не отдал/);
  const made = since(-1);
  assert.ok(made.includes('video_web') && made.includes('open b1'), made.join(', '));
});

test('the operator names a video that was refused a minute ago: YouTube is asked, not answered for', async () => {
  clips.length = 0;
  clock += 60_000;
  // aaaaaaaaaa2 was refused in the test before and waits.
  await assert.rejects(clipFromLink({ ...hero, candidateId: 4, byHand: true }, 'aaaaaaaaaa2', null), /not a bot/);
  assert.deepEqual(since(-1), ['open a2']);
  tube.aaaaaaaaaa2 = 'ok';
  assert.match((await clipFromLink({ ...hero, candidateId: 4, byHand: true }, 'aaaaaaaaaa2', null)) ?? '', /нужный момент не нашла/);
  assert.deepEqual(since(-1), ['open a2', 'clip_moment']);
});

test('every video of the search opened, the one from the web never did: "nothing fits", not a failed attempt', async () => {
  clips.length = 0;
  clock += 3 * HOUR;
  Object.assign(candidate, { clip_attempts: 0, clip_state: 'pending', clip_note: null });
  Object.assign(tube, { aaaaaaaaaa1: 'ok', aaaaaaaaaa2: 'ok', aaaaaaaaaa3: 'ok', cccccccccc1: 'bot' });
  webAnswer = ['cccccccccc1'];
  since(-1);
  const other = { ...hero, candidateId: 7 };
  opening = 2_000;

  // The first visit reads three videos, searches the web, and its one video is refused.
  assert.equal(await processClip(other), 'put-off');
  assert.ok(since(-1).includes('video_web'));
  assert.equal(clips.length, 3);
  // It is refused twice more and given up on. The three that were read began this same search: they count.
  clock += HOUR;
  assert.equal(await processClip(other), 'put-off');
  clock += HOUR;
  assert.equal(await processClip(other), 'done');
  assert.deepEqual(since(-1), ['open c1', 'open c1'], 'no model and no second search of the web');
  assert.equal(candidate.clip_state, 'none');
  assert.equal(candidate.clip_attempts, 1);
  opening = 0;
});

test('the picked videos are written down with the hero, and a finished search does not answer for the next one', async () => {
  // Left by the dispatcher that was here before: the search is not done again, its videos are opened at once.
  Object.assign(tube, { ccccccccc01: 'bot' });
  written = { at: clock, action: null, done: false, web: true, videos: [{ youtubeId: 'ccccccccc01', title: 'c', why: null }] } as Written;
  since(-1);
  const other = { ...hero, candidateId: 77 };
  assert.equal(await processClip(other), 'put-off');
  assert.deepEqual(since(-1), ['open 01']);
  assert.equal(kept()!.done, false);

  // A search that ended is closed but its links stay; the next one asks anew.
  written = { ...kept()!, done: true };
  clips.length = 0;
  Object.assign(tube, { aaaaaaaaaa1: 'bot', aaaaaaaaaa2: 'bot', aaaaaaaaaa3: 'bot' });
  clock += 3 * HOUR;
  await processClip({ ...hero, candidateId: 78 });
  assert.ok(since(-1).includes('video_pick'));
  assert.deepEqual(kept()!.videos.map((v) => v.youtubeId), ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3']);
  assert.equal(kept()!.done, false);
});

test('only the links: no video is opened, no attempt counted, and the clip search begins with the same videos', async () => {
  written = null;
  clips.length = 0;
  candidate.clip_attempts = 0;
  Object.assign(tube, { aaaaaaaaaa1: 'ok', aaaaaaaaaa2: 'ok', aaaaaaaaaa3: 'ok' });
  since(-1);
  clock += 3 * HOUR;
  const other = { ...hero, candidateId: 79 };
  assert.equal(await listVideos(other), 'listed');
  assert.deepEqual([...new Set(since(-1))], ['video_queries', 'yt-search', 'video_pick']);
  assert.equal(kept()!.videos.length, 3);
  assert.equal(candidate.clip_attempts, 0);
  // Asked again, it has nothing to do.
  assert.equal(await listVideos(other), 'listed');
  assert.deepEqual(since(-1), []);
  webAnswer = [];
  await processClip(other);
  const after = since(-1);
  assert.ok(after.includes('open a1'));
  assert.ok(!after.includes('yt-search'));
});

test("an own file longer than a post: the moment is found in its speech; a short one is taken whole", async () => {
  const file = 'file:5-1760000000000.video';
  said = Array.from({ length: 30 }, (_, i) => ({ startS: i * 10, endS: i * 10 + 8, text: `phrase ${i + 1}` }));
  ownLength = 300;
  momentAnswer = { found: true, first: 3, last: 5, speaker: 'hero', quote: 'q', reason: 'Говорит сам.' };
  await clipFromFile({ ...hero, candidateId: 5, byHand: true }, file, null);
  assert.deepEqual([saved[1], saved[4], saved[5], saved[6]], [file, 19.85, 48.35, 'hero']);
  momentAnswer = { found: false };
  await assert.rejects(clipFromFile({ ...hero, candidateId: 6, byHand: true }, file, null), /не услышала/);
  ownLength = 42.3;
  since(-1);
  await clipFromFile({ ...hero, candidateId: 7, byHand: true }, file, null);
  assert.deepEqual([saved[4], saved[5]], [0, 42.3]);
  // A recording of the longest stretch comes a little longer: taken as it is, nobody listens to it.
  ownLength = 140.4;
  await clipFromFile({ ...hero, candidateId: 8, byHand: true }, file, null);
  assert.deepEqual([saved[4], saved[5]], [0, 140]);
  assert.deepEqual(since(-1), []);
});
