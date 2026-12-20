import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articlePart, buildVerifyPrompt, parseLeads, parsePhrases, parseSift, parseVerified, siftRefusals, periodOf, personHits, searchPeriods, type LeadPages, type SourcePage } from '../src/index';

const page = (url: string): SourcePage => ({ url, title: `Title of ${url}`, date: '', text: 'Text of the page.' });
const item = (name: string, urls: string[]) => ({ name, story: 'История.', year_public: 2017, counterpart: null, involves_minor: false, sources: urls.map((url) => ({ url, title: null })) });

describe('a Wikipedia article about one story', () => {
  const html = `<p>Kevin Hart is an American comedian and actor, known for many films.</p>
    <p>He was born in Philadelphia and went to school there for many years.<sup class="reference"><a href="#cite_note-1">[1]</a></sup></p>
    <p>In 2017 he admitted cheating on his pregnant wife.<sup id="cite&#95;ref-x" class="reference"><a href="#cite_note-x-2">[2]</a></sup> They had a second child in 2020.<sup class="reference"><a href="#cite_note-3">[3]</a></sup></p>
    <ol><li id="cite_note-1"><a href="https://school.com/a">A</a></li><li id="cite&#95;note-x-2"><a href="https://news.com/cheating?a=1&amp;b=2">B</a> <a href="https://web.archive.org/web/1/https://news.com">Archived</a></li><li id="cite_note-3"><a href="https://baby.com/c">C</a></li></ol>`;

  it('gives the opening, the paragraph of the story and the links cited there, the closest first', () => {
    const part = articlePart(html, ['admits', 'cheating', 'wife', '2017'], 1000);
    assert.match(part.text, /^Kevin Hart is an American comedian[^\n]+\nIn 2017 he admitted cheating on his pregnant wife\. They had/);
    assert.deepEqual(part.links, ['https://news.com/cheating?a=1&b=2', 'https://baby.com/c']);
  });

  it('is empty when the article says nothing of the story', () => {
    assert.deepEqual(articlePart(html, ['tequila', 'Diageo'], 1000), { text: '', links: [] });
  });
});

describe('leads', () => {
  const req = { mode: 'similar_plot' as const, heroName: null, exclude: ['Mia Khalifa'], recent: ['Jay-Z'], max: 3 };

  it('drops people already found or written about, repeats, and names without a question', () => {
    const leads = parseLeads({ leads: [{ name: 'mia khalifa', query: 'x y' }, { name: 'Jay-Z', query: 'x' }, { name: 'Kevin Hart', query: 'admits cheating 2017' }, { name: 'Kevin Hart', query: 'again' }, { name: 'Chris Rock' }, 'x'] }, req);
    assert.deepEqual(leads, [{ name: 'Kevin Hart', query: 'Kevin Hart admits cheating 2017' }]);
  });

  it('keeps several stories of one person in "same hero" mode', () => {
    const leads = parseLeads({ leads: [{ name: 'Hart', query: 'car crash 2019' }, { name: 'Hart', query: 'Oscars 2018' }, { name: 'Hart', query: 'Oscars 2018' }] }, { ...req, mode: 'same_hero', heroName: 'Kevin Hart' });
    assert.deepEqual(leads.map((l) => l.query), ['Kevin Hart car crash 2019', 'Kevin Hart Oscars 2018']);
  });

  it('reads the phrases and leaves out articles that are not about a person', () => {
    assert.deepEqual(parsePhrases({ phrases: ['“parents disowned her” actress', 5, 'x', '"parents disowned her" actress'] }), ['"parents disowned her" actress']);
    const titles = ['List of NCIS characters', 'Head-On (film)', 'Enes Kanter Freedom', 'Bin Laden family', 'Enes Kanter Freedom', 'Prince (musician)'];
    assert.deepEqual(personHits(titles.map((title) => ({ title, snippet: '' }))).map((h) => h.title), ['Enes Kanter Freedom', 'Prince (musician)']);
    const about = ['Public image of Elon Musk', 'Trial of Conrad Murray', 'Death of Michael Jackson', 'Legacy Russell'];
    assert.deepEqual(personHits(about.map((title) => ({ title, snippet: '' }))).map((h) => h.title), ['Legacy Russell']);
  });
});

describe('checking the leads', () => {
  const wiki = 'https://en.wikipedia.org/wiki/Kevin_Hart';
  const group: LeadPages[] = [
    { lead: { name: 'Kevin Hart', query: 'q' }, pages: [page(wiki), page('https://cnn.com/1')], cited: ['https://nytimes.com/1'] },
    { lead: { name: 'Chris Rock', query: 'q' }, pages: [page('https://en.wikipedia.org/wiki/Chris_Rock')], cited: ['https://nytimes.com/2'] },
  ];

  it('throws out only a plain "no"', () => {
    assert.deepEqual(parseSift({ people: [{ name: 'Chris Rock', why: '', fits: false }] }, group).map((g) => g.lead.name), ['Kevin Hart']);
    assert.equal(parseSift('not json', group).length, 2);
  });

  it('says for the log whom it threw out and why', () => {
    assert.deepEqual(siftRefusals({ people: [{ name: ' Chris  Rock ', why: 'pages tell\nanother story', fits: false }, { name: 'Kevin Hart', why: 'fits', fits: true }, { name: 'No Why', fits: false }, { fits: false }] }), ['Chris Rock: pages tell another story', 'No Why']);
    assert.deepEqual(siftRefusals('not json'), []);
  });

  it('puts the real links back and takes no page shown for another person', () => {
    const [hart, ...rest] = parseVerified({ candidates: [item('Kevin Hart', ['https://page/1', 'https://page/2', 'https://page/3', 'https://made.up/1']), item('Somebody Else', ['https://made.up/2'])] }, group);
    assert.equal(rest.length, 0);
    assert.deepEqual(hart!.sources.map((s) => s.url), [wiki, 'https://cnn.com/1']);
  });

  it('takes the person from the story when the article is about a film', () => {
    const film: LeadPages[] = [{ ...group[0]!, lead: { ...group[0]!.lead, name: 'Ice Station Zebra' } }];
    assert.equal(parseVerified({ candidates: [item('Rock Hudson', ['https://page/1'])] }, film)[0]!.name, 'Rock Hudson');
    assert.equal(parseVerified({ candidates: [item('Kevin D. Hart', ['https://page/1'])] }, group)[0]!.name, 'Kevin Hart');
  });

  it('adds the newspaper Wikipedia cites when the article is the only page', () => {
    const [rock] = parseVerified({ candidates: [item('Chris Rock', ['https://page/3'])] }, group);
    assert.deepEqual(rock!.sources.map((s) => s.url), ['https://en.wikipedia.org/wiki/Chris_Rock', 'https://nytimes.com/2']);
    assert.match(rock!.sources[1]!.title!, /по ссылке из Википедии/);
  });

  it('numbers the pages the same way in the question and in the answer', () => {
    const prompt = buildVerifyPrompt({ plot: { plot: 'п', searchTemplate: 't', mustHave: [], examples: [] }, mode: 'similar_plot', heroName: null, periods: searchPeriods(new Date('2026-12-17')) }, group);
    assert.match(prompt, /<person name="Chris Rock"[^>]*>\n<page url="https:\/\/page\/3"/);
  });

  it('knows the period of a story', () => {
    const periods = searchPeriods(new Date('2026-12-17'));
    assert.deepEqual([2017, 2026, 1998, null].map((y) => periodOf(y, periods)), ['2015–2019', '2024–2026', '', '']);
  });
});
