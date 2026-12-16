import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildIdentityPrompt, describeEntity, namesakes, parseIdentity, parsePeople, peopleQuery, type Person, type WikidataEntity } from '../src/index';

const human = (id: string, about: string, born: number, wikis: number): WikidataEntity => ({
  id,
  labels: { en: { value: 'Sable Quint' } },
  descriptions: { en: { value: about } },
  claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }], P569: [{ mainsnak: { datavalue: { value: { time: `+${born}-01-01T00:00:00Z` } } } }] },
  sitelinks: Object.fromEntries(['enwiki', 'dewiki', 'frwiki', 'ruwiki'].slice(0, wikis).map((w) => [w, { title: 'Sable Quint' }])),
});

describe('which namesake is the hero', () => {
  const singer = human('Q1', 'American singer', 1980, 4);
  const actress = human('Q2', 'film actress', 1992, 1);
  const people: Person[] = [
    { name: 'Sable Quint', story: 'Актриса, 24 года.', storyYear: 2016, options: [singer, actress].map(describeEntity) },
    { name: 'Orrin Vale', story: 'Боксёр.', storyYear: 2010, options: ['boxer, born 1975'] },
  ];

  it('offers every fitting namesake with what is known about each', () => {
    assert.deepEqual(namesakes([singer, actress], 'Sable Quint', 2016).map((e) => e.id), ['Q1', 'Q2']);
    assert.deepEqual(namesakes([singer, actress], 'Sable Quint', 1985).map((e) => e.id), ['Q1']);
    const prompt = buildIdentityPrompt(people);
    for (const part of ['1. American singer, born 1980', '2. film actress, born 1992', 'Orrin Vale', 'became public in 2016']) assert.ok(prompt.includes(part), part);
  });

  it('asks about a list of names at once and puts the best known first', () => {
    const query = peopleQuery(['Sable Quint', 'Orrin "Bo"  Vale']);
    assert.ok(query.includes('"Sable Quint"@en "Sable Quint"@mul') && query.includes('"Orrin \\"Bo\\" Vale"@en'));
    const row = (name: string, id: string, n: number) => ({ name: { value: name }, p: { value: `http://www.wikidata.org/entity/${id}` }, n: { value: String(n) } });
    const found = parsePeople({ results: { bindings: [row('Sable Quint', 'Q2', 1), row('Sable Quint', 'Q1', 30), row('Sable Quint', 'Q1', 30), row('Sable Quint', 'Q3', 4)] } }, 2);
    assert.deepEqual([...found], [['Sable Quint', ['Q1', 'Q3']]]);
    assert.throws(() => parsePeople('busy', 2));
  });

  it('tells "none of them" from an answer that says nothing', () => {
    assert.deepEqual(parseIdentity('{"people":[{"number":1,"entry":2},{"number":2,"entry":0}]}', people), [1, null]);
    assert.deepEqual(parseIdentity('{"people":[{"number":1,"entry":7}]}', people), [undefined, undefined]);
    assert.deepEqual(parseIdentity('no answer', people), [undefined, undefined]);
  });
});
