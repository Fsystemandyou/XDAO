import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { INBOX_FILE_POSTS, INBOX_TEXT_CHARS, measuredTime, parseInboxFile, postOwnText, postTimeFromId, splitForIntake, type RawPost } from '../src/index';

const ID = '2132567935902204172';
const URL = `https://x.com/hanaraxbt/status/${ID}`;

const full = {
  url: URL,
  text: 'Full uncut text of the post.',
  views: 1234567,
  views_at: '2026-12-16T10:00:00Z',
  likes: 8744,
  reposts: 462,
  replies: 269,
  media_url: 'https://pbs.twimg.com/media/pic.jpg',
};

describe('label of a fan account', () => {
  it('is not taken for the words of the post', () => {
    const page = (label: string) => `flame\n@laflame_xq\nFollow\n${label}Yaya REVEALS something.\n5:15 PM · Dec 16, 2026\n10 Views`;
    assert.deepEqual(postOwnText(page('Fan account\n'), 'laflame_xq'), { text: 'Yaya REVEALS something.', cut: false });
    assert.deepEqual(postOwnText(page(''), 'laflame_xq'), { text: 'Yaya REVEALS something.', cut: false });
    // The author's own words are left alone.
    assert.equal(postOwnText('Fan account\nof the year', 'laflame_xq').text, 'Fan account\nof the year');
  });
});

it('the time of a measure means the same whatever the clock of the server shows', () => {
  const at = Date.UTC(2026, 11, 16, 10, 0, 0);
  for (const written of ['2026-12-16T10:00:00Z', '2026-12-16T10:00:00', '2026-12-16 10:00:00', '2026-12-16T10:00', '2026-12-16T11:00:00+01:00', at, at / 1000, String(at), String(at / 1000)]) {
    assert.equal(measuredTime(written), at, String(written));
  }
  for (const written of ['', 'вчера', null, undefined, {}]) assert.ok(Number.isNaN(measuredTime(written)), String(written));
});

describe('a measure time that cannot be true', () => {
  // The post of this link was written on 17.12.2026 at 20:18:25 UTC.
  const link = 'https://x.com/someone/status/2133658092873138308';
  const now = Date.UTC(2026, 11, 18, 3, 0, 0);
  const one = (views_at: string) => parseInboxFile([{ url: link, text: 'x', views: 5, views_at }], now);

  it('from the future: the post is taken with the time it came, and the file says so', () => {
    const { posts, errors } = one('2026-12-19T03:00:00Z');
    assert.equal(posts[0]!.measuredAt, new Date(now).toISOString());
    assert.match(errors[0]!, /из будущего/);
  });

  it('a clock a few minutes ahead is nothing to speak of', () => {
    const { posts, errors } = one('2026-12-18T03:05:00Z');
    assert.equal(posts[0]!.measuredAt, '2026-12-18T03:05:00.000Z');
    assert.deepEqual(errors, []);
  });

  it('from before the post was written: not taken', () => {
    const { posts, errors } = one('2026-12-17T20:00:00Z');
    assert.deepEqual(posts, []);
    assert.match(errors[0]!, /раньше публикации/);
    assert.equal(one('2026-12-17T20:18:30Z').posts.length, 1);
  });
});

describe('parseInboxFile', () => {
  it('reads a full post from an array and derives author, id and posted time from the link', () => {
    const { posts, errors } = parseInboxFile([full]);
    assert.equal(errors.length, 0);
    assert.equal(posts.length, 1);
    const p = posts[0]!;
    assert.equal(p.id, ID);
    assert.equal(p.authorHandle, 'hanaraxbt');
    assert.equal(p.url, URL);
    assert.equal(p.text, full.text);
    assert.equal(p.views, 1234567);
    assert.equal(p.likes, 8744);
    assert.equal(p.measuredAt, '2026-12-16T10:00:00.000Z');
    assert.equal(p.postedAt, new Date(postTimeFromId(ID)!).toISOString());
    assert.deepEqual(p.media, { kind: 'image', url: `${full.media_url}?name=small` });
  });

  it('knows the cover of a video by its address, and takes pictures only from the servers of X', () => {
    const cover = 'https://pbs.twimg.com/amplify_video_thumb/2133652364062056448/img/abc?format=jpg&name=medium';
    const other = 'https://abs.twimg.com/some/other/picture.png';
    const { posts, errors } = parseInboxFile([{ ...full, media_url: cover }, { ...full, media_url: other }, { ...full, media_url: 'https://example.com/pic.jpg' }, { ...full, media_url: 'http://pbs.twimg.com.evil.example/a.jpg' }, { ...full, media_url: 7 }]);
    assert.equal(errors.length, 0);
    assert.deepEqual(posts[0]!.media, { kind: 'video', url: cover.replace('medium', 'small') });
    assert.deepEqual(posts[1]!.media, { kind: 'image', url: other });
    // The operator's browser would open such an address by itself.
    assert.deepEqual(posts.slice(2).map((p) => p.media), [null, null, null]);
    // A zero byte in the address would be refused by the database together with the whole file.
    assert.equal(parseInboxFile([{ ...full, media_url: 'https://pbs.twimg.com/x\u0000y' }]).posts[0]!.media, null);
  });

  it('a post with numbers or a link the database cannot hold is skipped, and the rest of the file is read', () => {
    const at = '2026-12-16T10:00:00Z';
    const { posts, errors } = parseInboxFile([
      { url: 'https://x.com/a/status/36500000000000000000000', text: 'x', views: 5, views_at: at },
      { ...full, views: -5 },
      { ...full, views: 1e30 },
      { ...full, views_at: '+275000-01-01T00:00:00Z' },
      { ...full, views: 1500.4, likes: -1, reposts: 2.6, replies: 1e40 },
    ]);
    assert.equal(errors.length, 4);
    assert.match(errors[0]!, /время публикации/);
    assert.match(errors[1]!, /просмотр/);
    assert.match(errors[3]!, /врем/);
    assert.deepEqual([posts[0]!.views, posts[0]!.likes, posts[0]!.reposts, posts[0]!.replies], [1500, null, 3, null]);
  });

  it('drops the zero character, cuts a text no post can be as long as, and reads it fast whatever stands before it', () => {
    const { posts } = parseInboxFile([{ ...full, text: 'a\u0000b' }, { ...full, text: 'я'.repeat(INBOX_TEXT_CHARS + 5) }]);
    assert.equal(posts[0]!.text, 'ab');
    assert.equal(posts[1]!.text.length, INBOX_TEXT_CHARS);
    assert.equal(posts[1]!.textCut, true);
    const started = Date.now();
    parseInboxFile([{ ...full, text: ' '.repeat(400_000) + 'x' }, { ...full, text: '\n'.repeat(400_000) + 'x' }]);
    assert.ok(Date.now() - started < 1500, 'a long run of spaces must not take seconds');
  });

  it('reads no more posts from one file than can be stored in one piece', () => {
    const { posts, errors } = parseInboxFile(Array.from({ length: INBOX_FILE_POSTS + 3 }, () => full));
    assert.equal(posts.length, INBOX_FILE_POSTS);
    assert.match(errors.at(-1)!, /прочитаны первые/);
  });

  it('takes three zeros under a seen post as "not counted"', () => {
    const zeros = { likes: 0, reposts: 0, replies: 0 };
    const { posts } = parseInboxFile([{ ...full, ...zeros }, { ...full, ...zeros, views: 40 }, { ...full, ...zeros, replies: 2 }]);
    assert.deepEqual([posts[0]!.likes, posts[0]!.reposts, posts[0]!.replies], [null, null, null]);
    assert.equal(posts[1]!.likes, 0);
    assert.deepEqual([posts[2]!.likes, posts[2]!.replies], [0, 2]);
  });

  it('accepts an object with a posts array', () => {
    const { posts } = parseInboxFile({ posts: [full] });
    assert.equal(posts.length, 1);
  });

  it('reads views written as a string with separators, and leaves absent counters null', () => {
    const { posts } = parseInboxFile([{ url: URL, text: 'x', views: '1,234,567', views_at: '2026-12-16T10:00:00Z' }]);
    assert.equal(posts[0]!.views, 1234567);
    assert.equal(posts[0]!.likes, null);
    assert.equal(posts[0]!.media, null);
    // A fraction written as a string may mean thousands: it is not guessed at. As a number it is rounded.
    const odd = parseInboxFile([
      { url: URL, text: 'x', views: '1.234', views_at: '2026-12-16T10:00:00Z' },
      { url: URL, text: 'x', views: '1,2', likes: '1.5', views_at: '2026-12-16T10:00:00Z' },
      { url: URL, text: 'x', views: 1234.4, likes: '7.0', views_at: '2026-12-16T10:00:00Z' },
    ]);
    assert.equal(odd.errors.length, 1, odd.errors.join('; '));
    assert.deepEqual(odd.posts.map((p) => [p.views, p.likes]), [[12, null], [1234, 7]]);
  });

  it('skips a post without a usable link', () => {
    const { posts, errors } = parseInboxFile([{ text: 'x', views: 5, views_at: '2026-12-16T10:00:00Z' }]);
    assert.equal(posts.length, 0);
    assert.match(errors[0]!, /ссылк/);
  });

  it('skips a post with empty text, missing views, or missing measure time', () => {
    const base = { url: URL };
    const empty = parseInboxFile([{ ...base, text: '  ', views: 5, views_at: '2026-12-16T10:00:00Z' }]);
    assert.match(empty.errors[0]!, /текст/);
    const noViews = parseInboxFile([{ ...base, text: 'x', views_at: '2026-12-16T10:00:00Z' }]);
    assert.match(noViews.errors[0]!, /просмотр/);
    const noTime = parseInboxFile([{ ...base, text: 'x', views: 5 }]);
    assert.match(noTime.errors[0]!, /врем/);
  });

  it('keeps the good posts and reports the bad ones from the same file', () => {
    const { posts, errors } = parseInboxFile([full, { text: 'no link', views: 1, views_at: '2026-12-16T10:00:00Z' }]);
    assert.equal(posts.length, 1);
    assert.equal(errors.length, 1);
  });

  it('rejects a file that is neither an array nor an object with posts', () => {
    const { posts, errors } = parseInboxFile({ hello: 'world' });
    assert.equal(posts.length, 0);
    assert.equal(errors.length, 1);
  });
});

it('what the page prints around a post is dropped, its own words stay', () => {
  const body = "A casino's AI said he was a match.\n\nHe wasn't. Doors open at 7:33 PM.";
  const foot = '5:15 PM · Dec 16, 2026\n·\n109\nViews\n4\nReplying to @Kaivo0x\n\n\nReply';
  for (const clock of ['', '00:00\n', '00:01 / 02:02\n', 'Last edited\n', '6:03\nLast edited\n']) {
    assert.deepEqual(postOwnText(`Kaivo\n@Kaivo0x\nFollow\n${body}\n${clock}${foot}`, 'Kaivo0x'), { text: body, cut: false });
  }
  assert.deepEqual(postOwnText(`Kaivo\n@Kaivo0x\n${body}\n${foot}`, 'kaivo0x'), { text: body, cut: false });
  assert.deepEqual(postOwnText(`Kaivo\n@Kaivo0x\nFollow\n${foot}`, 'Kaivo0x'), { text: '', cut: false });
  // A collector may drop the name and keep the handle, and stop right after the first counter.
  assert.deepEqual(postOwnText(`@Kaivo0x\nFollow\n${body}\n02:45\n9:18 PM · Dec 17, 2026\n·\n11.1K`, 'Kaivo0x'), { text: body, cut: false });
});

it('a copy that stopped halfway is marked as cut', () => {
  assert.deepEqual(postOwnText('Shotta\n@shottasxbt\nFollow\nShe talks about ', 'shottasxbt'), { text: 'She talks about', cut: true });
});

it('an ordinary text is left as it came', () => {
  for (const text of ['Follow\nme', 'Met @Kaivo0x today.\n5:15 PM · Dec 16, 2026\nmore', '  spaces  ']) {
    assert.deepEqual(postOwnText(text, 'Kaivo0x'), { text, cut: false });
  }
});

describe('which new posts the intake takes', () => {
  const rule = { maxAgeDays: 3, minViews: 1000 };
  const DAY = 86_400_000;
  const posted = Date.parse('2026-12-10T12:00:00Z');
  const post = (id: string, views: number, ageDays: number): RawPost => ({
    id,
    authorHandle: 'someone',
    url: `https://x.com/someone/status/${id}`,
    text: 'Text',
    postedAt: new Date(posted).toISOString(),
    views,
    likes: null,
    reposts: null,
    replies: null,
    measuredAt: new Date(posted + ageDays * DAY).toISOString(),
    media: null,
  });

  it('keeps the length of a video and drops a senseless one', () => {
    const at = Date.UTC(2026, 11, 20);
    const url = `https://x.com/a/status/${((BigInt(at - 3_600_000) - 1288834974657n) << 22n).toString()}`;
    const read = (video_s: unknown) => parseInboxFile([{ url, text: 'words', views: 5000, views_at: new Date(at).toISOString(), video_s }], at).posts[0]!.videoS;
    assert.equal(read(61.5), 61.5);
    for (const bad of [0, -3, 'long', null, undefined, 1e9]) assert.equal(read(bad), undefined, String(bad));
  });

  it('leaves out a new post older than the limit', () => {
    const split = splitForIntake([post('1', 500_000, 4), post('2', 500_000, 2.9)], new Set(), rule);
    assert.deepEqual([split.taken.map((p) => p.id), split.old, split.few], [['2'], 1, 0]);
  });

  it('leaves out a new post with too few views', () => {
    const split = splitForIntake([post('1', 999, 0.5), post('2', 1000, 0.5)], new Set(), rule);
    assert.deepEqual([split.taken.map((p) => p.id), split.old, split.few], [['2'], 0, 1]);
  });

  it('always takes a post the panel already has, so its views are still measured', () => {
    const split = splitForIntake([post('1', 5, 200)], new Set(['1']), rule);
    assert.deepEqual([split.taken.map((p) => p.id), split.old, split.few], [['1'], 0, 0]);
  });

  it('follows the limits it is given, and zero switches a check off', () => {
    assert.equal(splitForIntake([post('1', 400, 10)], new Set(), { maxAgeDays: 0, minViews: 0 }).taken.length, 1);
    assert.equal(splitForIntake([post('1', 400, 10)], new Set(), { maxAgeDays: 30, minViews: 100 }).taken.length, 1);
    assert.equal(splitForIntake([post('1', 400, 10)], new Set(), { maxAgeDays: 30, minViews: 500 }).few, 1);
  });
});
