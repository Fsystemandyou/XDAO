import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MEASURES, type AccountPost, type Measure, type PeerPost, type PostVerdict } from '@xdao/shared';
import { buildFacts } from '../src/ours/facts';
import { choosePeers, sideOf } from '../src/ours/peers';
import { aroundNote, bestVideo, readPostsAnswer, readProfileAnswer, readSecondAnswer, readStatus, videoCopy } from '../src/ours/profile';

const NOW = new Date('2026-12-15T12:00:00Z');
const hoursBack = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const user = { screen_name: 'Some_Name', name: 'Some', avatar_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg', followers: 120, statuses: 15 };

test('a profile is read; not found, closed and somebody else are told apart', () => {
  const got = readProfileAnswer({ code: 200, user }, 'some_name');
  assert.deepEqual(got, { kind: 'profile', profile: { handle: 'Some_Name', name: 'Some', avatarUrl: 'https://pbs.twimg.com/profile_images/1/a_200x200.jpg', followers: 120, posts: 15 } });
  assert.equal(readProfileAnswer({ code: 200, user: { ...user, protected: true } }, 'some_name').kind, 'closed');
  assert.equal(readProfileAnswer({ code: 404 }, 'some_name').kind, 'missing');
  assert.equal(readProfileAnswer({ code: 200, user }, 'other').kind, 'trouble');
  assert.deepEqual(readProfileAnswer({ code: 429 }, 'some_name'), { kind: 'trouble', reason: 'ответ 429', refused: true });
  assert.deepEqual(readProfileAnswer({ code: 500 }, 'some_name'), { kind: 'trouble', reason: 'ответ 500', refused: false }, 'its own failure is no refusal');
  assert.equal(readProfileAnswer('<html>', 'some_name').kind, 'trouble');
});

const status = (id: string, more: object = {}) => ({ id, text: ' Hello ', author: { screen_name: 'some_name' }, created_timestamp: 1_797_000_000, views: 10, likes: 2, reposts: 1, replies: 0, quotes: 0, bookmarks: 3, replying_to: null, ...more });

test('posts of a page: reposts and answers are left out', () => {
  const got = readPostsAnswer({ code: 200, results: [status('11111'), status('22222', { author: { screen_name: 'other' } }), status('33333', { replying_to: { screen_name: 'other' } }), { id: 'x' }], cursor: { bottom: 'next' } }, 'Some_Name', NOW);
  assert.ok(got.kind === 'posts');
  assert.deepEqual(got.posts.map((p) => p.id), ['11111']);
  assert.equal(got.posts[0]!.text, 'Hello');
  assert.equal(got.next, 'next');
});

test('a list of posts that did not come is trouble, not "no posts"', () => {
  assert.equal(readPostsAnswer({ code: 404, results: [] }, 'some_name', NOW).kind, 'trouble');
});

test('no views and a length of nought mean "not said"', () => {
  const got = readStatus(status('11111', { views: 0, media: { all: [{ type: 'video', duration: 0, thumbnail_url: 'https://pbs.twimg.com/a.jpg', url: 'https://video.twimg.com/a.mp4' }] } }), NOW)!;
  assert.deepEqual([got.views, got.videoS, got.videoUrl], [null, null, 'https://video.twimg.com/a.mp4']);
});

test('the small copy of a video is taken, and only from the server of X', () => {
  const copy = (rate: number, host = 'video.twimg.com') => ({ container: 'mp4', bitrate: rate, url: `https://${host}/${rate}.mp4` });
  assert.equal(videoCopy({ formats: [copy(2_000_000), copy(300_000), copy(800_000)] }), 'https://video.twimg.com/800000.mp4');
  assert.equal(videoCopy({ formats: [copy(300_000)] }), 'https://video.twimg.com/300000.mp4');
  assert.equal(videoCopy({ formats: [copy(800_000, 'example.com')], url: 'https://example.com/a.mp4' }), null);
});

test('for editing the best copy of the first video is taken, and only from the server of X', () => {
  const copy = (rate: number, host = 'video.twimg.com') => ({ container: 'mp4', bitrate: rate, url: `https://${host}/${rate}.mp4` });
  const post = (...all: object[]) => ({ media: { all } });
  assert.equal(bestVideo(post({ type: 'photo' }, { type: 'video', formats: [copy(2_000_000), copy(9_000_000, 'example.com'), copy(300_000)] })), 'https://video.twimg.com/2000000.mp4');
  assert.equal(bestVideo(post({ type: 'gif', formats: [], url: 'https://video.twimg.com/g.mp4' })), 'https://video.twimg.com/g.mp4');
  assert.equal(bestVideo(post({ type: 'video', formats: [copy(25_000_000), copy(10_000_000)] })), 'https://video.twimg.com/10000000.mp4', 'not the 4K one');
  assert.equal(bestVideo({ media: {}, quote: post({ type: 'video', formats: [copy(800_000)] }) }), 'https://video.twimg.com/800000.mp4', 'the quoted post has it');
  assert.equal(bestVideo(post({ type: 'photo' })), null);
  assert.equal(bestVideo(null), null);
});

test('the second service names only the posts of the account itself', () => {
  const t = (tweetID: string, more: object = {}) => ({ tweetID, user_screen_name: 'Some_Name', text: 'x', replyingTo: null, retweetURL: null, ...more });
  const raw = { screen_name: 'Some_Name', name: 'Some', followers_count: 7, tweet_count: 9, protected: false, profile_image_url: null, latest_tweets: [t('11111'), t('22222', { replyingTo: 'other' }), t('33333', { text: 'RT @other: x' }), t('44444', { user_screen_name: 'other' })] };
  const got = readSecondAnswer(raw, 'some_name')!;
  assert.deepEqual([got.profile.followers, got.closed, got.postIds], [7, false, ['11111']]);
  assert.deepEqual(got.reposts, [], 'a repost without a date is not taken');
  assert.equal(readSecondAnswer({ error: 'Extract error' }, 'some_name'), null);
});

test('the second service gives the reposts of the account and how old its answer is', () => {
  const t = (tweetID: string, more: object = {}) => ({ tweetID, user_screen_name: 'Some_Name', text: 'x', replyingTo: null, retweetURL: null, date_epoch: 1797866570, ...more });
  const raw = {
    screen_name: 'Some_Name', followers_count: 7, tweet_count: 9, protected: false, fetched_on: 1797872422,
    latest_tweets: [
      t('11111'),
      t('22222', { text: 'RT @samplefriend: AMERICA', retweetURL: 'https://twitter.com/i/status/1999999999999999991' }),
      t('33333', { text: 'RT @Some_Name: own one', retweetURL: null, date_epoch: undefined, date: 'Mon Dec 21 15:22:50 +0000 2026' }),
      t('44444', { text: 'RT @x: not ours', user_screen_name: 'other' }),
      t('55555', { text: 'RT @x: no date', date_epoch: undefined }),
    ],
  };
  const got = readSecondAnswer(raw, 'some_name')!;
  assert.deepEqual(got.postIds, ['11111']);
  assert.deepEqual(got.reposts, [
    { id: '22222', originalId: '1999999999999999991', originalHandle: 'samplefriend', at: new Date(1797866570_000).toISOString() },
    { id: '33333', originalId: null, originalHandle: 'Some_Name', at: '2026-12-21T15:22:50.000Z' },
  ]);
  assert.equal(got.fetchedAt, new Date(1797872422_000).toISOString());
});

test('reading through the second service is never silent', () => {
  assert.match(aroundNote({ whole: true, lagMinutes: 47 }), /запасной \(его данные отстают на 47 мин\)/);
  assert.doesNotMatch(aroundNote({ whole: true, lagMinutes: 2 }), /отстают/);
  assert.match(aroundNote({ whole: false, lagMinutes: null }), /не отдаются/);
});

/* ---------- facts and comparisons ---------- */

const post = (postId: string, ageH: number, views: number, likes: number, more: Partial<AccountPost> = {}): AccountPost => ({
  postId, url: '', text: `Story number ${postId} about a man and his house.`, postedAt: hoursBack(ageH), media: null, videoS: null, measuredAt: null,
  measures: Object.fromEntries(MEASURES.map((m) => [m, { now: m === 'views' ? views : m === 'likes' ? likes : null, gain: null, hours: null }])) as Record<Measure, AccountPost['measures'][Measure]>,
  tempoPerHour: null, spark: [], times: null, verdict: 'usual' as PostVerdict, analysis: null, rising: null, from: null, ...more,
});
const usualOnes = [1, 2, 3, 4, 5, 6].map((i) => post(`5000${i}`, 60 + i * 24, 1000, 10));
const factsOf = (p: AccountPost, posts = [...usualOnes, p]) => buildFacts({ post: p, posts, followers: 500, niche: [], timeZone: 'Europe/Warsaw', now: NOW }).map((f) => f.text).join('\n');

test('few views with the usual response point at the reach, a weak response at the post', () => {
  assert.match(factsOf(post('1', 72, 200, 2)), /дело скорее в показах/);
  assert.match(factsOf(post('1', 72, 200, 0)), /не зацепил/);
  assert.match(factsOf(post('1', 72, 200, 2)), /×0,2 к обычному/);
});

test('with too few posts nothing is compared', () => {
  const text = factsOf(post('1', 72, 200, 2), usualOnes.slice(0, 2));
  assert.match(text, /Сравнить с обычным нельзя/);
  assert.doesNotMatch(text, /обычно \d/);
});

test('posts of the same account close by are counted', () => {
  assert.match(factsOf(post('1', 72, 200, 2), [...usualOnes, post('2', 73, 10, 1), post('3', 71, 10, 1)]), /за три часа до него 1, в следующие полтора часа 1/);
});

test('a post like any other of its author teaches nothing; unknown authors are held against the niche', () => {
  assert.deepEqual([sideOf(1, 5, 9, false), sideOf(1, 0.5, 9, false), sideOf(1, 1, 9, false), sideOf(1, 0.9, 9, true)], ['strong', 'weak', null, 'weak']);
  assert.deepEqual([sideOf(9, null, 9, false), sideOf(8, null, 9, false)], ['strong', 'weak']);
});

test('similar posts: the strongest first, own best and worst beside them, numbered', () => {
  const found = (postId: string, side: 'strong' | 'weak', times: number | null, views = 1): PeerPost => ({ id: '', postId, url: '', author: 'a', text: 't', postedAt: hoursBack(60), views, times, likes1k: null, reposts1k: null, bookmarks1k: null, media: null, videoS: null, side, own: false, sameStory: false, why: null });
  const mine = [post('71', 60, 9000, 1, { times: 9, verdict: 'hit' }), post('72', 60, 100, 1, { times: 0.1, verdict: 'low' }), post('73', 60, 9000, 1, { times: 9, verdict: 'hit' })];
  const got = choosePeers([found('1', 'strong', null, 99), found('2', 'strong', 4), found('3', 'weak', 0.5), found('4', 'weak', 0.1)], mine, '73');
  assert.deepEqual(got.map((p) => [p.id, p.postId, p.side, p.own]), [
    ['P1', '2', 'strong', false],
    ['P2', '1', 'strong', false],
    ['P3', '71', 'strong', true],
    ['P4', '4', 'weak', false],
    ['P5', '3', 'weak', false],
    ['P6', '72', 'weak', true],
  ]);
});
