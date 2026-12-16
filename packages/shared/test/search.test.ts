import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterRound, buildSearchPrompt, mergeCandidates, parseCandidates, type FoundCandidate, type PlotLevel } from '../src/index';

const NOW = new Date('2026-12-11T00:00:00Z');
const plot: PlotLevel = {
  plot: 'звезде недоплатили',
  searchTemplate: 'Famous actors who were paid far less than a co-star.',
  mustHave: ['названа сумма или факт недоплаты'],
  examples: ['Tamsin Roe', 'Orrin Vale'],
};
const period = { from: 2010, to: 2014, label: '2010–2014' };

describe('search prompt', () => {
  it('asks for other people in the period and lists exclusions and checks', () => {
    const prompt = buildSearchPrompt({ plot, period, mode: 'similar_plot', heroName: 'Sable Quint', exclude: ['Sable Quint', 'Orrin Vale'], max: 6 });
    assert.ok(prompt.includes('between 2010 and 2014'));
    assert.ok(prompt.includes('Do not return these people: Sable Quint; Orrin Vale'));
    assert.ok(prompt.includes('- названа сумма или факт недоплаты'));
    assert.ok(prompt.includes('up to 6 real'));
  });

  it('passes on the names that came to mind as unchecked leads, without those already found', () => {
    const prompt = buildSearchPrompt({ plot, period, mode: 'similar_plot', heroName: null, exclude: ['Orrin Vale'], max: 6 });
    assert.ok(prompt.includes('were not checked: Tamsin Roe.'));
    assert.ok(!buildSearchPrompt({ plot, period, mode: 'same_hero', heroName: 'Sable Quint', exclude: [], max: 6 }).includes('came to mind'));
    assert.ok(!buildSearchPrompt({ plot: { ...plot, examples: [] }, period, mode: 'similar_plot', heroName: null, exclude: [], max: 6 }).includes('came to mind'));
  });

  it('says beforehand whom the filter will drop: the little known and the recent ones', () => {
    const req = { plot, period, heroName: 'Sable Quint', exclude: [], recent: ['Nell Arden'], max: 6 };
    const prompt = buildSearchPrompt({ ...req, mode: 'similar_plot' });
    assert.ok(prompt.includes('no use either: Nell Arden') && prompt.includes('Wikipedia article of their own'));
    // Other stories of one hero: the hero is given, whoever it is.
    const same = buildSearchPrompt({ ...req, mode: 'same_hero' });
    assert.ok(!same.includes('Nell Arden') && !same.includes('Wikipedia article'));
  });

  it('switches to other stories of the same hero', () => {
    const prompt = buildSearchPrompt({ plot, period, mode: 'same_hero', heroName: 'Sable Quint', exclude: [], max: 6 });
    assert.ok(prompt.includes('OTHER true, notable stories about Sable Quint'));
    assert.ok(prompt.includes('(nobody)'));
  });
});

describe('parseCandidates', () => {
  const item = (patch: Record<string, unknown> = {}) => ({
    name: 'Kasimir Dune',
    story: 'В 2012 году получил втрое меньше партнёра по команде и публично об этом рассказал.',
    year_public: 2012,
    counterpart: 'клуб',
    involves_minor: false,
    sources: [
      { url: 'https://example.com/a#section', title: 'A' },
      { url: 'https://example.com/a', title: 'duplicate' },
      { url: 'https://news.example.org/b', title: null },
      { url: 'javascript:alert(1)' },
      { url: 'not a url' },
      'https://third.example.net/c',
    ],
    ...patch,
  });

  it('reads a good item, keeps only real distinct web links', () => {
    const [c] = parseCandidates({ candidates: [item()] }, [], NOW);
    assert.equal(c?.name, 'Kasimir Dune');
    assert.equal(c?.yearPublic, 2012);
    assert.equal(c?.involvesMinor, false);
    assert.deepEqual(c?.sources.map((s) => s.url), ['https://example.com/a', 'https://news.example.org/b', 'https://third.example.net/c']);
  });

  it('accepts free text around the JSON and a bare list', () => {
    assert.equal(parseCandidates(`Нашёл:\n${JSON.stringify({ candidates: [item()] })}\nВсё.`, [], NOW).length, 1);
    assert.equal(parseCandidates([item()], [], NOW).length, 1);
  });

  it('drops excluded people, repeats and items without a name or a story', () => {
    const answer = { candidates: [item({ name: 'ORRIN  VALE' }), item(), item({ name: 'kasimir dune' }), item({ name: '' }), item({ name: 'X Y', story: null }), 7] };
    assert.deepEqual(parseCandidates(answer, ['Orrin Vale'], NOW).map((c) => c.name), ['Kasimir Dune']);
  });

  it('treats odd years as unknown and an unclear minor flag as true', () => {
    const answer = { candidates: [item({ name: 'A B', year_public: '2015' }), item({ name: 'C D', year_public: 3024 }), item({ name: 'E F', year_public: null, involves_minor: 'no' })] };
    const parsed = parseCandidates(answer, [], NOW);
    assert.deepEqual(parsed.map((c) => c.yearPublic), [2015, null, null]);
    assert.deepEqual(parsed.map((c) => c.involvesMinor), [false, false, true]);
  });

  it('survives garbage', () => {
    assert.deepEqual(parseCandidates('no json', [], NOW), []);
    assert.deepEqual(parseCandidates({ candidates: 'x' }, [], NOW), []);
    assert.deepEqual(parseCandidates(null, [], NOW), []);
  });
});

describe('rounds', () => {
  const c = (name: string, sources: number): FoundCandidate => ({ name, story: 's', yearPublic: 2010, counterpart: null, involvesMinor: false, sources: Array.from({ length: sources }, (_, i) => ({ url: `https://e.com/${name}/${i}`, title: null })) });

  it('merges agents and keeps the better-sourced copy of the same person', () => {
    const merged = mergeCandidates([[c('Ann Lee', 1), c('Bo Ray', 2)], [c('ann  LEE', 3)]]);
    assert.deepEqual(merged.map((m) => [m.name, m.sources.length]), [['ann  LEE', 3], ['Bo Ray', 2]]);
  });

  it('stops at five heroes, tops up to three rounds, hands over what it has at the deadline', () => {
    assert.equal(afterRound(5, 1, false), 'done');
    assert.equal(afterRound(3, 1, false), 'next_round');
    assert.equal(afterRound(3, 2, false), 'next_round');
    assert.equal(afterRound(3, 3, false), 'partial');
    assert.equal(afterRound(0, 3, false), 'failed');
    assert.equal(afterRound(2, 1, true), 'partial');
    assert.equal(afterRound(0, 1, true), 'failed');
    assert.equal(afterRound(6, 1, true), 'done');
  });
});
