import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseInboxFile, postOwnText, postTimeFromId } from '../src/index';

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

  it('knows the cover of a video by its address, and keeps a picture from elsewhere as it came', () => {
    const cover = 'https://pbs.twimg.com/amplify_video_thumb/2133652364062056448/img/abc?format=jpg&name=medium';
    const { posts } = parseInboxFile([{ ...full, media_url: cover }, { ...full, media_url: 'https://example.com/pic.jpg' }]);
    assert.deepEqual(posts[0]!.media, { kind: 'video', url: cover.replace('medium', 'small') });
    assert.deepEqual(posts[1]!.media, { kind: 'image', url: 'https://example.com/pic.jpg' });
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
