import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chunk,
  collectStalled,
  dueRemeasures,
  dueSources,
  parseCount,
  parseMedia,
  remeasureEveryMinutes,
  sourceUrl,
  validateSource,
  type MeasuredPost,
  type SourceInfo,
} from '../src/index';

const NOW = new Date('2026-12-11T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const hoursAgo = (h: number) => minutesAgo(h * 60);

describe('parseCount', () => {
  it('reads plain and abbreviated counters', () => {
    assert.equal(parseCount('987'), 987);
    assert.equal(parseCount('1,234'), 1234);
    assert.equal(parseCount('1.234.567'), 1234567);
    assert.equal(parseCount('12.3K'), 12300);
    assert.equal(parseCount('2.6M Views'), 2600000);
    assert.equal(parseCount('1B'), 1000000000);
  });

  it('reads the Russian interface', () => {
    assert.equal(parseCount('45 тыс.'), 45000);
    assert.equal(parseCount('1,2 млн просмотров'), 1200000);
    assert.equal(parseCount('12 345'), 12345);
  });

  it('keeps a trailing word from being read as a multiplier', () => {
    assert.equal(parseCount('532 Views'), 532);
    assert.equal(parseCount('7 просмотров'), 7);
  });

  it('returns null when there is no number', () => {
    assert.equal(parseCount(''), null);
    assert.equal(parseCount(null), null);
    assert.equal(parseCount('Views'), null);
  });
});

describe('parseMedia', () => {
  it('keeps the picture of a post and asks for the small size', () => {
    assert.deepEqual(parseMedia('https://pbs.twimg.com/media/AbC?format=jpg&name=900x900', false), {
      kind: 'image',
      url: 'https://pbs.twimg.com/media/AbC?format=jpg&name=small',
    });
    assert.equal(parseMedia('https://pbs.twimg.com/media/AbC.jpg:large', false)?.url, 'https://pbs.twimg.com/media/AbC.jpg?name=small');
  });

  it('knows a video by its still or by the player on the page', () => {
    assert.equal(parseMedia('https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg', false)?.kind, 'video');
    assert.equal(parseMedia('https://pbs.twimg.com/media/AbC?format=jpg', true)?.kind, 'video');
  });

  it('refuses avatars, other hosts and broken addresses', () => {
    assert.equal(parseMedia('https://pbs.twimg.com/profile_images/1/a.jpg', false), null);
    assert.equal(parseMedia('https://example.com/media/a.jpg', false), null);
    assert.equal(parseMedia('http://pbs.twimg.com/media/a.jpg', false), null);
    assert.equal(parseMedia('not a link', false), null);
    assert.equal(parseMedia(null, true), null);
  });
});

describe('sources', () => {
  it('builds the page address for each kind', () => {
    assert.equal(sourceUrl('account', '@setleaks'), 'https://x.com/setleaks');
    assert.equal(sourceUrl('list', '1234567890'), 'https://x.com/i/lists/1234567890');
    assert.equal(sourceUrl('search', 'paid less than co-star'), 'https://x.com/search?q=paid%20less%20than%20co-star&f=live');
  });

  it('cleans and checks what the operator typed', () => {
    assert.deepEqual(validateSource('account', ' @setleaks '), { ok: true, value: 'setleaks' });
    assert.equal(validateSource('account', 'has space').ok, false);
    assert.deepEqual(validateSource('list', 'https://x.com/i/lists/1234567890'), { ok: true, value: '1234567890' });
    assert.equal(validateSource('list', 'abc').ok, false);
    assert.equal(validateSource('search', 'a').ok, false);
  });

  const source = (patch: Partial<SourceInfo>): SourceInfo => ({
    id: 1,
    kind: 'account',
    value: 'setleaks',
    active: true,
    intervalMinutes: 30,
    lastPlannedAt: null,
    hasOpenTask: false,
    ...patch,
  });

  it('plans a source that was never read or whose interval has passed', () => {
    assert.deepEqual(dueSources([source({ id: 1 }), source({ id: 2, lastPlannedAt: minutesAgo(31) })], NOW), [1, 2]);
  });

  it('skips sources that are off, already queued or read recently', () => {
    const sources = [
      source({ id: 1, active: false }),
      source({ id: 2, hasOpenTask: true }),
      source({ id: 3, lastPlannedAt: minutesAgo(10) }),
    ];
    assert.deepEqual(dueSources(sources, NOW), []);
  });
});

describe('re-measuring', () => {
  const settings = { windowHours: 30, minViews: 600_000, remeasureBatch: 20 };
  const post = (patch: Partial<MeasuredPost>): MeasuredPost => ({
    postId: 'p',
    postedAt: hoursAgo(8),
    lastMeasuredAt: minutesAgo(45),
    views: 200_000,
    ...patch,
  });

  it('measures young posts more often and stops after the window', () => {
    assert.equal(remeasureEveryMinutes(1, 30), 20);
    assert.equal(remeasureEveryMinutes(8, 30), 30);
    assert.equal(remeasureEveryMinutes(20, 30), 60);
    assert.equal(remeasureEveryMinutes(31, 30), null);
  });

  it('picks posts whose interval has passed, most viewed first', () => {
    const due = dueRemeasures(
      [
        post({ postId: 'small', views: 80_000 }),
        post({ postId: 'big', views: 900_000 }),
        post({ postId: 'fresh', lastMeasuredAt: minutesAgo(5) }),
        post({ postId: 'old', postedAt: hoursAgo(40) }),
      ],
      NOW,
      settings,
    );
    assert.deepEqual(due, ['big', 'small']);
  });

  it('drops quiet posts after three hours but keeps watching new ones', () => {
    const due = dueRemeasures(
      [
        post({ postId: 'quiet', views: 2_000 }),
        post({ postId: 'new', postedAt: hoursAgo(1), views: 2_000, lastMeasuredAt: minutesAgo(25) }),
        post({ postId: 'never', postedAt: hoursAgo(1), views: null, lastMeasuredAt: null }),
      ],
      NOW,
      settings,
    );
    assert.deepEqual(due.sort(), ['never', 'new']);
  });

  it('opens a never-measured post when the likes from the feed suggest it is worth it', () => {
    // Threshold 600k views: tracking starts at 60k views, taken as 100 likes.
    const unread = (patch: Partial<MeasuredPost>) => post({ views: null, lastMeasuredAt: null, ...patch });
    const due = dueRemeasures(
      [
        unread({ postId: 'big', likes: 8_815 }),
        unread({ postId: 'hit-with-few-likes', likes: 456 }),
        unread({ postId: 'enough', likes: 100 }),
        unread({ postId: 'quiet', likes: 60 }),
        unread({ postId: 'young-rising', postedAt: hoursAgo(1), likes: 30 }),
        unread({ postId: 'young-quiet', postedAt: hoursAgo(1), likes: 20 }),
        unread({ postId: 'old-unknown', likes: null }),
        unread({ postId: 'too-old', postedAt: hoursAgo(40), likes: 50_000 }),
      ],
      NOW,
      settings,
    );
    assert.deepEqual(due, ['big', 'hit-with-few-likes', 'enough', 'young-rising']);
  });

  it('does not queue a page again before its interval, even if no views came back', () => {
    const unread = (patch: Partial<MeasuredPost>) => post({ views: null, lastMeasuredAt: null, likes: 5_000, ...patch });
    assert.deepEqual(dueRemeasures([unread({ lastTriedAt: minutesAgo(10) })], NOW, settings), []);
    assert.deepEqual(dueRemeasures([unread({ lastTriedAt: minutesAgo(45) })], NOW, settings), ['p']);
    // A measured post that was queued a moment ago waits too.
    assert.deepEqual(dueRemeasures([post({ lastTriedAt: minutesAgo(2) })], NOW, settings), []);
  });

  it('splits work into batches', () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunk([], 3), []);
  });
});

describe('why no new posts come in', () => {
  it('is told when nobody collects, and only then', () => {
    const now = new Date('2026-12-16T08:00:00Z');
    const said = (active: number, seenAt: string | null, dataAt: string | null = null) => collectStalled({ active, seenAt, dataAt }, now);
    assert.equal(said(1, '2026-12-16T06:30:00Z'), null);
    assert.match(said(1, '2026-12-16T04:30:00Z')!, /уже 3 ч/);
    assert.match(said(1, null)!, /ещё ни разу/);
    // No account of its own: the files are what counts.
    assert.equal(said(0, null, '2026-12-16T06:30:00Z'), null);
    assert.match(said(0, '2026-12-16T07:59:00Z', '2026-12-16T04:30:00Z')!, /уже 3 ч: файлы/);
    assert.match(said(0, null)!, /inbox не приходят/);
  });
});
