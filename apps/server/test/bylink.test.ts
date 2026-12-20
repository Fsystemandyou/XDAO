import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OddAnswers, readAnswer, type KnownPost, type LinkReading } from '../src/collect/bylink';

const at = new Date('2026-12-17T12:00:00Z');
const known: KnownPost = { id: '11', url: 'https://x.com/a/status/11', authorHandle: 'a', postedAt: '2026-12-17T00:00:00.000Z', views: 100, hasMedia: false };
const video = { type: 'video', url: 'https://video.twimg.com/x.mp4', thumbnail_url: 'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg' };
const answer = (tweet: object) => ({ code: 200, tweet: { id: '11', text: 'The whole text ', views: 250, likes: 5, retweets: 2, replies: 1, media: { all: [video] }, ...tweet } });
const post = (raw: unknown, k = known) => {
  const r = readAnswer(raw, k, at);
  assert.equal(r.kind, 'post');
  return (r as Extract<typeof r, { kind: 'post' }>).post;
};

describe('a post read by its link', () => {
  it('gives the text, the views and the still of the video', () => {
    const p = post(answer({}));
    assert.equal(p.text, 'The whole text');
    assert.deepEqual([p.views, p.likes, p.reposts, p.replies], [250, 5, 2, 1]);
    assert.equal(p.measuredAt, at.toISOString());
    assert.equal(p.textCut, undefined);
    assert.deepEqual(p.media, { kind: 'video', url: 'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg?name=small' });
  });

  it('keeps a picture that is already known', () => {
    assert.equal(post(answer({}), { ...known, hasMedia: true }).media, null);
  });

  it('takes a photo, and takes a post without any picture', () => {
    assert.equal(post(answer({ media: { all: [{ type: 'photo', url: 'https://pbs.twimg.com/media/b.jpg?name=orig' }] } })).media?.kind, 'image');
    assert.equal(post(answer({ media: undefined })).media, null);
  });

  it('does not store a count that is missing or smaller than the known one', () => {
    for (const views of [null, 0, 99]) assert.equal(post(answer({ views })).views, null);
  });

  it('tells a removed post from a service in trouble', () => {
    assert.equal(readAnswer({ code: 404 }, known, at).kind, 'gone');
    assert.equal(readAnswer({ code: 401 }, known, at).kind, 'gone');
    for (const raw of [null, 'html', { code: 500 }, { code: 429 }]) assert.equal(readAnswer(raw, known, at).kind, 'trouble');
    // Trouble with one post must not stop the reading of the others.
    for (const raw of [{ code: 200 }, { code: 418 }, answer({ id: '12' })]) assert.equal(readAnswer(raw, known, at).kind, 'odd');
  });
});

describe('strange answers of the reading service', () => {
  const odd: LinkReading = { kind: 'odd', reason: 'ответ undefined' };
  const post = { kind: 'post', post: {} } as unknown as LinkReading;

  it('one or two are the posts\' own trouble, a run of them is the service\'s, and its posts get their misses back', () => {
    const answers = new OddAnswers();
    const got = ['a', 'b', 'c', 'd'].map((id) => answers.judge(odd, id));
    assert.deepEqual(got.map((g) => g.reading.kind), ['odd', 'odd', 'trouble', 'odd']);
    assert.deepEqual(got.map((g) => g.forgive), [[], [], ['a', 'b'], []]);
  });

  it('a good answer between them starts the count anew', () => {
    const answers = new OddAnswers();
    assert.deepEqual([odd, odd, post, odd, odd, { kind: 'gone' } as LinkReading, odd, odd].map((r, i) => answers.judge(r, String(i)).reading.kind), ['odd', 'odd', 'post', 'odd', 'odd', 'gone', 'odd', 'odd']);
  });

  it('a post that is odd by itself is not taken for the service every time', () => {
    const answers = new OddAnswers();
    for (const id of ['a', 'b', 'c']) answers.judge(odd, id);
    // After the rest the same post is asked first and is odd again: now it is counted against the post, and the queue moves on.
    assert.deepEqual(answers.judge(odd, 'c'), { reading: odd, forgive: [] });
    assert.equal(answers.judge(post, 'd').reading.kind, 'post');
  });
});
