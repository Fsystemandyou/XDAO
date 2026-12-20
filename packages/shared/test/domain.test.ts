import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_FILTER_SETTINGS,
  DEMO_POSTS,
  agoLabel,
  buildCard,
  buildFreshCard,
  compactNumber,
  countCategories,
  countWord,
  demoFeed,
  demoFresh,
  demoRow,
  demoSnapshots,
  timesUsual,
  groupByHero,
  hoursToHit,
  initials,
  isStale,
  matchesQuery,
  normalizeName,
  orderCards,
  parsePostUrl,
  parsePostUrls,
  sameName,
  screenCandidate,
  tempoPerHour,
  looksRounded,
  gainOver,
  type CandidateFacts,
} from '../src/index';

const NOW = new Date('2026-12-11T12:00:00Z');
const at = (hoursBack: number) => new Date(NOW.getTime() - hoursBack * 3_600_000).toISOString();

describe('gainOver', () => {
  it('is null with fewer than two measurements or a span too short to say', () => {
    assert.equal(gainOver([]), null);
    assert.equal(gainOver([{ at: at(0), views: 10 }]), null);
    assert.equal(gainOver([{ at: at(0.1), views: 10 }, { at: at(0), views: 90 }]), null);
  });

  it('counts from the oldest measurement of the last day', () => {
    const known = [
      { at: at(40), views: 100_000 },
      { at: at(20), views: 300_000 },
      { at: at(2.5), views: 650_000 },
      { at: at(0), views: 700_000 },
    ];
    assert.deepEqual(gainOver(known), { views: 400_000, hours: 20 });
  });

  it('falls back to the measurement before the day and never goes below zero', () => {
    assert.deepEqual(gainOver([{ at: at(50), views: 900 }, { at: at(0), views: 1900 }]), { views: 1000, hours: 50 });
    assert.deepEqual(gainOver([{ at: at(3), views: 12_200_000 }, { at: at(0), views: 12_150_000 }]), { views: 0, hours: 3 });
  });
});

describe('tempoPerHour', () => {
  it('is null with fewer than two measurements', () => {
    assert.equal(tempoPerHour([]), null);
    assert.equal(tempoPerHour([{ at: at(0), views: 10 }]), null);
  });

  it('uses the oldest measurement inside the lookback window', () => {
    const tempo = tempoPerHour([
      { at: at(6), views: 100_000 },
      { at: at(3), views: 400_000 },
      { at: at(1), views: 600_000 },
      { at: at(0), views: 700_000 },
    ]);
    assert.equal(tempo, 100_000); // (700k - 400k) / 3h
  });

  it('falls back to the closest older measurement when the window is empty', () => {
    const tempo = tempoPerHour([
      { at: at(10), views: 0 },
      { at: at(0), views: 500_000 },
    ]);
    assert.equal(tempo, 50_000);
  });

  it('ignores measurements that are too close together', () => {
    const tempo = tempoPerHour([
      { at: new Date(NOW.getTime() - 60_000).toISOString(), views: 1 },
      { at: at(0), views: 900 },
    ]);
    assert.equal(tempo, null);
  });

  it('never goes negative and does not depend on input order', () => {
    assert.equal(
      tempoPerHour([
        { at: at(0), views: 90 },
        { at: at(2), views: 100 },
      ]),
      0,
    );
  });
});

describe('names', () => {
  it('normalises case, accents, punctuation and spacing', () => {
    assert.equal(normalizeName('  Zoë  Saint-Clair Jr. '), 'zoe saint clair jr');
    assert.ok(sameName('Orrin Vale', 'ORRIN   VALE'));
    assert.ok(!sameName('', ''));
  });

  it('builds initials', () => {
    assert.equal(initials('Orrin Vale'), 'OV');
    assert.equal(initials('Cher'), 'C');
    assert.equal(initials('Mary Jo Kline'), 'MK');
  });
});

describe('screenCandidate', () => {
  const ok: CandidateFacts = {
    yearPublic: 2014,
    birthYear: 1980,
    involvesMinor: false,
    sourceCount: 2,
    lastNichePostAt: null,
  };
  const screen = (patch: Partial<CandidateFacts>) =>
    screenCandidate({ ...ok, ...patch }, DEFAULT_FILTER_SETTINGS, NOW);

  it('accepts a clean candidate', () => {
    assert.deepEqual(screen({}), { verdict: 'accept', reason: null });
  });

  it('rejects stories public before 2000, keeps the year 2000 itself', () => {
    assert.equal(screen({ yearPublic: 1999 }).reason, 'before_min_year');
    assert.equal(screen({ yearPublic: 2000 }).verdict, 'accept');
  });

  it('rejects anything involving a minor', () => {
    assert.equal(screen({ involvesMinor: true }).reason, 'minor');
    assert.equal(screen({ birthYear: 2010 }).reason, 'minor');
    // 18 by year arithmetic may still be 17: rejected.
    assert.equal(screen({ birthYear: 1996, yearPublic: 2014 }).reason, 'minor');
    assert.equal(screen({ birthYear: 1995, yearPublic: 2014 }).verdict, 'accept');
  });

  it('checks minors before every other rule', () => {
    assert.equal(screen({ involvesMinor: true, sourceCount: 0, yearPublic: 1990 }).reason, 'minor');
  });

  it('rejects stories with fewer than two sources', () => {
    assert.equal(screen({ sourceCount: 1 }).reason, 'no_sources');
  });

  it('sends a story without a year to manual review', () => {
    assert.deepEqual(screen({ yearPublic: null }), { verdict: 'manual', reason: 'year_unknown' });
    assert.equal(screen({ yearPublic: null, story: 'В 1994 году он вспомнил, а в 2015-м подтвердил.' }).reason, 'year_unknown');
  });

  it('drops a story whose every year is long ago, even if nobody said when it became public', () => {
    assert.equal(screen({ yearPublic: null, story: 'Снялся в последних фильмах серии в 1949–1950 годах.' }).reason, 'before_min_year');
  });

  it('rejects heroes the niche posted about inside the repeat window', () => {
    assert.equal(screen({ lastNichePostAt: at(24 * 10) }).reason, 'recent_repeat');
    assert.equal(screen({ lastNichePostAt: at(24 * 31) }).verdict, 'accept');
  });
});

describe('post links', () => {
  it('reads x.com and twitter.com links', () => {
    assert.deepEqual(parsePostUrl('https://x.com/setleaks/status/1990000000000000002?s=20'), {
      handle: 'setleaks',
      postId: '1990000000000000002',
      url: 'https://x.com/setleaks/status/1990000000000000002',
    });
    assert.equal(parsePostUrl('https://twitter.com/a_b/status/12345678/photo/1')?.postId, '12345678');
  });

  it('rejects everything else', () => {
    assert.equal(parsePostUrl('https://x.com/setleaks'), null);
    assert.equal(parsePostUrl('https://example.com/x.com/a/status/12345678'), null);
    assert.equal(parsePostUrl('not a link'), null);
  });

  it('splits pasted text, drops blanks and duplicates', () => {
    const result = parsePostUrls(
      ['https://x.com/a/status/11111111', '', '  https://x.com/a/status/11111111  ', 'junk', 'https://x.com/b/status/22222222'].join(
        '\r\n',
      ),
    );
    assert.deepEqual(
      result.valid.map((v) => v.postId),
      ['11111111', '22222222'],
    );
    assert.deepEqual(result.invalid, ['junk']);
  });
});

describe('format', () => {
  it('puts a noun after a number', () => {
    const word = (n: number) => countWord(n, ['пост', 'поста', 'постов']);
    assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25, 111].map(word), ['пост', 'поста', 'постов', 'постов', 'постов', 'пост', 'поста', 'постов', 'постов']);
  });

  it('shortens numbers the way the cards show them', () => {
    assert.equal(compactNumber(2_610_000), '2.6M');
    assert.equal(compactNumber(2_040_000), '2.0M');
    assert.equal(compactNumber(970_000), '970k');
    assert.equal(compactNumber(999_600), '1.0M');
    assert.equal(compactNumber(716), '716');
  });

  it('labels age in hours', () => {
    assert.equal(agoLabel(at(27), NOW), '27 ч назад');
    assert.equal(agoLabel(at(0.5), NOW), 'меньше часа назад');
  });
});

describe('fresh posts', () => {
  const niche = { minViews: 100_000, windowHours: 72 };
  const row = (hoursBack: number) => ({ ...demoRow(DEMO_POSTS[0]!, 0, NOW), postedAt: at(hoursBack) });
  const state = (hoursBack: number, views: number | null) =>
    buildFreshCard(row(hoursBack), views === null ? [] : [{ at: at(0), views }], at(0), niche, NOW).state;

  it('says why a post is or is not a hit', () => {
    assert.equal(state(5, 100_000), 'hit');
    assert.equal(state(5, 99_999), 'low');
    assert.equal(state(72, 100_000), 'hit');
    assert.equal(state(73, 14_000_000), 'old');
    assert.equal(state(5, null), 'unmeasured');
  });

  it('keeps a post that came without views', () => {
    const card = buildFreshCard(row(5), [], at(1), niche, NOW);
    assert.equal(card.views, null);
    assert.equal(card.tempoPerHour, null);
    assert.equal(card.receivedAt, at(1));
  });

  it('shows the last received first', () => {
    const times = demoFresh(NOW).cards.map((c) => Date.parse(c.receivedAt));
    assert.deepEqual(times, [...times].sort((a, b) => b - a));
  });
});

describe('choosing among the cards', () => {
  const niche = { minViews: 100_000, windowHours: 72 };
  const post = (views: number | null, tempo: number | null, age = 10, measured = 0) => ({ views, tempoPerHour: tempo, measuredAt: at(measured), postedAt: at(age + measured) });

  it('tells in how many hours a post becomes a hit', () => {
    assert.equal(hoursToHit(post(60_000, 10_000), niche, NOW), 4);
    assert.equal(hoursToHit(post(99_900, 10_000), niche, NOW), 1);
    // Measured once: 40 thousand in ten hours, 60 more take 15: not soon. In five hours it is.
    assert.equal(hoursToHit(post(40_000, null), niche, NOW), null);
    assert.equal(hoursToHit(post(40_000, null, 5), niche, NOW), 8);
    // The count is three hours old: of the four hours one is left. Five hours old: any moment now.
    assert.equal(hoursToHit(post(60_000, 10_000, 10, 3), niche, NOW), 1);
    assert.equal(hoursToHit(post(50_000, 10_000, 10, 2), niche, NOW), 3);
    assert.equal(hoursToHit(post(50_000, 10_000, 10, 5.9), niche, NOW), 1);
  });

  it('does not guess where there is nothing to go by', () => {
    assert.equal(hoursToHit(post(100_000, 10_000), niche, NOW), null); // already a hit
    assert.equal(hoursToHit(post(90_000, 0), niche, NOW), null); // stands still
    assert.equal(hoursToHit(post(null, null), niche, NOW), null);
    assert.equal(hoursToHit(post(300, null, 0.1), niche, NOW), null); // minutes old
    assert.equal(hoursToHit(post(60_000, 10_000, 70), niche, NOW), null); // too old by then
    assert.equal(hoursToHit(post(60_000, 10_000, 10, 7), niche, NOW), null); // the count is old
  });

  it('marks old measurements', () => {
    assert.equal(isStale(at(5.9), NOW), false);
    assert.equal(isStale(at(6), NOW), true);
    assert.equal(isStale(null, NOW), false);
  });

  it('orders by views, pace or age', () => {
    const a = { id: 'a', views: 5, tempoPerHour: null, measuredAt: at(0), postedAt: at(1) };
    const b = { id: 'b', views: 9, tempoPerHour: 1, measuredAt: at(0), postedAt: at(3) };
    const c = { id: 'c', views: null, tempoPerHour: 7, measuredAt: at(0), postedAt: at(2) };
    const ids = (order: 'views' | 'tempo' | 'new') => orderCards([a, b, c], order, NOW).map((x) => x.id).join('');
    assert.deepEqual([ids('views'), ids('tempo'), ids('new')], ['bac', 'cba', 'acb']);
    // A fast pace of yesterday does not stand above a slow one of now.
    assert.deepEqual(orderCards([{ ...c, measuredAt: at(20) }, b], 'tempo', NOW).map((x) => x.id), ['b', 'c']);
  });

  it('finds by every word, in the name, the author and the text', () => {
    const card = demoFeed(NOW).cards.find((x) => x.hero)!;
    assert.equal(matchesQuery(card, ''), true);
    assert.equal(matchesQuery(card, `${card.hero!.name.toUpperCase()}  @${card.author}`), true);
    assert.equal(matchesQuery(card, `${card.hero!.name} nosuchword`), false);
  });

  it('puts posts about one hero together and leaves unknown heroes apart', () => {
    const hero = (id: number | null) => ({ hero: id === null ? null : { ...demoFeed(NOW).cards.find((x) => x.hero)!.hero!, id } });
    const groups = groupByHero([hero(1), hero(null), hero(2), hero(1), hero(null)]);
    assert.deepEqual(groups.map((g) => [g.card.hero?.id ?? null, g.more.length]), [[1, 1], [null, 0], [2, 0], [null, 0]]);
  });

  it('remembers when a post crossed the threshold', () => {
    const card = buildCard(demoRow(DEMO_POSTS[0]!, 0, NOW), [{ at: at(1), views: 150 }, { at: at(3), views: 90 }, { at: at(2), views: 120 }], 100);
    assert.equal(card?.hitAt, at(2));
    assert.equal(card?.measuredAt, at(1));
  });
});

describe('feed', () => {
  it('returns no card for a post that was never measured', () => {
    assert.equal(buildCard(demoRow(DEMO_POSTS[0]!, 0, NOW), []), null);
  });

  it('builds the demo feed sorted by views with matching counters', () => {
    const feed = demoFeed(NOW);
    assert.equal(feed.total, DEMO_POSTS.length);
    const views = feed.cards.map((c) => c.views);
    assert.deepEqual(views, [...views].sort((a, b) => b - a));
    assert.equal(
      feed.categories.reduce((sum, c) => sum + c.count, 0),
      feed.total,
    );
    assert.deepEqual(countCategories([], feed.categories).map((c) => c.count), feed.categories.map(() => 0));
  });

  it('reports the tempo the demo post was built with', () => {
    const post = DEMO_POSTS[0]!;
    const card = buildCard(demoRow(post, 0, NOW), demoSnapshots(post, NOW));
    assert.equal(card?.tempoPerHour, post.tempo);
    assert.equal(card?.views, post.views);
    assert.equal(card?.spark.length, 8);
  });

  it('blocks threads on posts that are not labelled yet', () => {
    const post = DEMO_POSTS[0]!;
    const card = buildCard({ ...demoRow(post, 0, NOW), labeled: false }, demoSnapshots(post, NOW));
    assert.equal(card?.canContinue, false);
    assert.ok(card?.blockedReason?.includes('не размечен'));
  });

  it('blocks threads on posts that involve a minor', () => {
    const blocked = demoFeed(NOW).cards.filter((c) => !c.canContinue);
    assert.equal(blocked.length, 1);
    assert.ok(blocked[0]!.blockedReason);
  });
});

describe('rounded counts beside exact ones', () => {
  const at = (h: number, views: number) => ({ at: new Date(Date.UTC(2026, 11, 17, 10) + h * 3_600_000).toISOString(), views });

  it('knows a count in millions as a feed shows it', () => {
    for (const v of [4_800_000, 1_000_000, 1_200_000, 12_100_000]) assert.ok(looksRounded(v), String(v));
    // Below a million a feed shows the count to a hundred views: as good as exact.
    for (const v of [4_818_503, 994_600, 126_000, 45_300, 10_000, 14_660_000, 0]) assert.ok(!looksRounded(v), String(v));
  });

  it('does not make a flat post grow out of "4.8M"', () => {
    const flat = [at(0, 4_818_503), at(1, 4_800_000), at(2.9, 4_819_334)];
    assert.equal(tempoPerHour(flat), Math.round(831 / 2.9));
    assert.equal(gainOver(flat)?.views, 831);
    // The same when the rounded count is the one the pace is counted from: the exact one before it is too old.
    assert.equal(tempoPerHour([at(-5, 4_818_503), at(-2, 4_800_000), at(0, 4_819_334)]), 0);
    assert.equal(tempoPerHour([at(-30, 1_000_500), at(-2, 4_800_000), at(0, 4_801_000)]), 0);
    // The usual order: a feed gives "4.8M", then the post is read by its link. That is not 79 000 views gained.
    assert.equal(tempoPerHour([at(0, 4_800_000), at(1, 4_879_000)]), 0);
    // A feed that shows an older count than the one already known adds nothing either.
    assert.equal(tempoPerHour([at(0, 4_950_000), at(1, 4_800_000), at(2, 4_951_000)]), 500);
    assert.equal(tempoPerHour([at(0, 4_900_000), at(1, 4_800_000), at(2, 4_985_000)]), 0);
    // An exact count that went wrong (far below what a feed showed before it) is not a ceiling for anything.
    const wrong = [at(0, 4_800_000), at(1, 3_950_123), at(2, 4_800_000), at(3, 4_800_000)];
    assert.equal(gainOver(wrong)?.views, 0);
    assert.equal(tempoPerHour([at(0, 4_800_000), at(1, 480_000), at(2, 4_900_000), at(3, 4_900_000)]), Math.round(100_000 / 3));
    // And one that went wrong upward does not lift every rounded count after it.
    const up = [at(0, 1_000_500), at(1, 9_000_001), at(2, 1_050_000), at(3, 1_100_000)];
    assert.equal(gainOver(up)?.views, 99_500);
    assert.equal(tempoPerHour(up), Math.round(99_500 / 3));
    // The same across the million line, where the old number looks exact ("994.6K").
    assert.equal(tempoPerHour([at(-5, 1_050_000), at(-2, 994_600), at(0, 1_000_000)]), 2_700);
    // An exact count, then a feed showing an old number, then a newer one: no more than the feed's own step.
    assert.equal(gainOver([at(-30, 1_150_000), at(-5, 1_000_000), at(0, 1_100_000)])?.views, 100_000);
  });

  it('does not stop a growing post at a rounded count', () => {
    // The last count is rounded: at least what was seen before it.
    assert.equal(tempoPerHour([at(0, 1_100_412), at(1, 1_265_853), at(2, 1_200_000)]), Math.round(165_441 / 2));
    // Measured exactly, then seen only in a feed: the growth is all there.
    const seen = [at(0, 4_818_503), at(1, 4_819_334), at(2, 4_900_000), at(2.5, 5_000_000), at(3.5, 5_100_000)];
    assert.equal(tempoPerHour(seen), Math.round((5_100_000 - 4_819_334) / 2.5));
    assert.deepEqual(gainOver(seen), { views: 281_497, hours: 3.5 });
    assert.equal(tempoPerHour([at(0, 1_265_853), at(0.5, 1_270_011), at(1.5, 1_400_000)]), Math.round((1_400_000 - 1_265_853) / 1.5));
    const slow = [at(0, 4_818_503), at(1, 4_819_334), at(5, 4_900_000), at(10, 5_000_000), at(20, 5_100_000)];
    assert.equal(tempoPerHour(slow), 10_000);
    assert.deepEqual(gainOver(slow), { views: 281_497, hours: 20 });
  });

  it('counts from rounded ones where nothing better is known', () => {
    assert.equal(tempoPerHour([at(0, 1_200_000), at(1, 1_900_000)]), 700_000);
    assert.equal(tempoPerHour([at(0, 1_200_000), at(1, 1_200_000)]), 0);
    assert.equal(tempoPerHour([at(0, 1_412_345), at(1.5, 1_650_210), at(3, 2_000_000)]), Math.round((2_000_000 - 1_412_345) / 3));
    assert.equal(tempoPerHour([at(0, 4_818_503), at(1, 4_900_000)]), 81_497);
    // Growth past what a rounded count could have been is growth: "1.2M" was 1 299 999 at most.
    assert.equal(tempoPerHour([at(-5, 1_050_000), at(-1, 1_200_000), at(0, 1_450_000)]), 150_001);
    assert.equal(tempoPerHour([at(0, 1_050_000), at(1, 1_200_000), at(2, 1_450_000)]), 200_000);
    // Thousands are taken as they are.
    assert.equal(tempoPerHour([at(0, 41_234), at(2, 60_321), at(4, 100_000)]), Math.round((100_000 - 60_321) / 2));
  });

  it('leaves no reading out: a pace is known wherever it was known before', () => {
    assert.equal(tempoPerHour([at(-10, 4_700_321), at(-2, 4_800_000), at(-0.08, 4_810_000), at(0, 4_810_400)]), 200);
    assert.equal(tempoPerHour([at(0, 4_818_503), at(0.08, 4_818_600), at(2, 4_800_000)]), Math.round(97 / 2));
  });
});

it('says how far above the author\'s usual views a post is, and nothing when it is not', () => {
  assert.deepEqual([timesUsual(900_000, 265_000), timesUsual(2_460_000, 100_000), timesUsual(190_000, 100_000), timesUsual(null, 5), timesUsual(5000, null), timesUsual(5000, 0)], [3.4, 25, null, null, null, null]);
  const row = { ...demoRow(DEMO_POSTS[0]!, 0, NOW), usualViews: 100 };
  assert.equal(buildCard(row, [{ at: NOW.toISOString(), views: 700 }])?.timesUsual, 7);
});
