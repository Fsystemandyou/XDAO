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
