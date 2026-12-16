import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fameScore,
  heroFacts,
  isHuman,
  nameMatches,
  pageviewsRange,
  pickHeroEntity,
  sumPageviews,
  type WikidataEntity,
} from '../src/index';

const item = (id: string) => ({ mainsnak: { datavalue: { value: { id } } } });

// Shaped like a wbgetentities answer, with an invented person.
const actress: WikidataEntity = {
  id: 'Q900001',
  labels: { en: { value: 'Sable Quint' }, ru: { value: 'Сейбл Квинт' } },
  aliases: { en: [{ value: 'Sable A. Quint' }] },
  descriptions: { en: { value: 'American actress' }, ru: { value: 'американская актриса' } },
  claims: {
    P31: [item('Q5')],
    P569: [{ mainsnak: { datavalue: { value: { time: '+1990-08-15T00:00:00Z' } } } }],
    P18: [{ mainsnak: { datavalue: { value: 'Sable Quint 2024 (cropped).jpg' } } }],
  },
  sitelinks: {
    enwiki: { title: 'Sable Quint' },
    ruwiki: { title: 'Квинт, Сейбл' },
    dewiki: { title: 'Sable Quint' },
    commonswiki: { title: 'Category:Sable Quint' },
    enwikiquote: { title: 'Sable Quint' },
  },
};
const film: WikidataEntity = { id: 'Q900002', labels: { en: { value: 'Sable Quint' } }, claims: { P31: [item('Q11424')] } };
const namesake: WikidataEntity = { id: 'Q900003', labels: { en: { value: 'Sable Quinton' } }, claims: { P31: [item('Q5')] } };

describe('choosing the entity', () => {
  it('recognises humans and names, including aliases and other languages', () => {
    assert.ok(isHuman(actress));
    assert.ok(!isHuman(film));
    assert.ok(nameMatches(actress, 'sable  QUINT'));
    assert.ok(nameMatches(actress, 'Sable A. Quint'));
    assert.ok(nameMatches(actress, 'Сейбл Квинт'));
    assert.ok(!nameMatches(actress, 'Sable'));
  });

  it('skips non-humans and near names, keeps search order', () => {
    assert.equal(pickHeroEntity([film, namesake, actress], 'Sable Quint')?.id, 'Q900001');
    assert.equal(pickHeroEntity([film, namesake], 'Sable Quint'), null);
    assert.equal(pickHeroEntity([], 'Sable Quint'), null);
  });

  it('of several namesakes takes the best known one, and never one without an article', () => {
    const clerk: WikidataEntity = { ...actress, id: 'Q900005', sitelinks: { dewiki: { title: 'x' } } };
    const ancestor: WikidataEntity = { ...actress, id: 'Q900006', sitelinks: { commonswiki: { title: 'x' } } };
    assert.equal(pickHeroEntity([ancestor, clerk, actress], 'Sable Quint')?.id, 'Q900001');
    assert.equal(pickHeroEntity([ancestor], 'Sable Quint'), null);
  });

  it('does not take a namesake from another century', () => {
    const when = (year: number) => [{ mainsnak: { datavalue: { value: { time: `+${year}-01-01T00:00:00Z` } } } }];
    const old: WikidataEntity = { ...actress, id: 'Q900009', claims: { ...actress.claims, P569: when(1840), P570: when(1922) } };
    assert.equal(pickHeroEntity([old, actress], 'Sable Quint', 2003)?.id, 'Q900001');
    assert.equal(pickHeroEntity([old], 'Sable Quint', 2003), null);
    assert.equal(pickHeroEntity([old], 'Sable Quint'), null);
    // Not born yet when the story came out.
    assert.equal(pickHeroEntity([actress], 'Sable Quint', 1985), null);
    // A story that came out some years after the death is about this person.
    const late: WikidataEntity = { ...actress, claims: { ...actress.claims, P570: when(2010) } };
    assert.equal(pickHeroEntity([late], 'Sable Quint', 2012)?.id, 'Q900001');
    assert.equal(pickHeroEntity([late], 'Sable Quint', 2020), null);
    // Without a year: a star of the past is taken, an unknown person of the past is not.
    const sitelinks = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${String.fromCharCode(97 + (i % 26))}${i > 25 ? "x" : "y"}wiki`, { title: 'x' }]));
    const past = { ...actress.claims, P569: when(1908), P570: when(1989) };
    assert.equal(pickHeroEntity([{ ...actress, claims: past }], 'Sable Quint'), null);
    assert.equal(pickHeroEntity([{ ...actress, claims: past, sitelinks }], 'Sable Quint')?.id, 'Q900001');
  });
});

describe('heroFacts', () => {
  it('reads birth year, photo, article links and description', () => {
    assert.deepEqual(heroFacts(actress), {
      wikidataId: 'Q900001',
      birthYear: 1990,
      imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Sable_Quint_2024_(cropped).jpg?width=160',
      sitelinks: 3,
      hasWiki: true,
      enwikiTitle: 'Sable Quint',
      description: 'американская актриса',
    });
  });

  it('copes with an almost empty entity', () => {
    assert.deepEqual(heroFacts({ id: 'Q1' }), {
      wikidataId: 'Q1',
      birthYear: null,
      imageUrl: null,
      sitelinks: 0,
      hasWiki: false,
      enwikiTitle: null,
      description: null,
    });
  });
});

describe('page views and fame', () => {
  it('sums monthly views and tolerates a broken answer', () => {
    assert.equal(sumPageviews({ items: [{ views: 1000 }, { views: 2500 }, {}] }), 3500);
    assert.equal(sumPageviews({ title: 'Not found.' }), 0);
    assert.equal(sumPageviews(null), 0);
  });

  it('asks for the last twelve full months', () => {
    assert.deepEqual(pageviewsRange(new Date('2026-12-11T12:00:00Z')), { start: '20251201', end: '20261130' });
    assert.deepEqual(pageviewsRange(new Date('2026-01-05T00:00:00Z')), { start: '20250101', end: '20251231' });
  });

  it('scores fame from 0 to 100 and grows with both numbers', () => {
    assert.equal(fameScore(0, 0), 0);
    assert.equal(fameScore(10_000, 0), 40);
    assert.equal(fameScore(1_000_000, 0), 70);
    assert.equal(fameScore(10_000_000, 0), 85);
    assert.equal(fameScore(1_000_000_000, 200), 100);
    assert.ok(fameScore(1_000_000, 40) > fameScore(1_000_000, 0));
  });
});
