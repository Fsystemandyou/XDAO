import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clockExact, parseJson3, parseWhisper, phraseMoment, phraseText, toPhrases } from '../src/index';

const said = (line: string, from: number, gap = 0.35) => ({ tStartMs: from * 1000, dDurationMs: 6000, segs: line.split(' ').map((w, i) => ({ utf8: i ? ` ${w}` : w, tOffsetMs: Math.round(i * gap * 1000) })) });

describe('speech as phrases', () => {
  // Recognised subtitles: no full stops, lines broken anywhere, the next line begins while the first is still shown.
  const segments = parseJson3({ events: [said('thank you so much so I was sitting', 10), said('there alone', 12.8), said('and then he came in', 15)] });

  it('breaks at a pause, not at the end of a line', () => {
    assert.deepEqual(toPhrases(segments).map((p) => p.text), ['thank you so much so I was sitting there alone', 'and then he came in']);
  });
  it('breaks at full stops and new speakers when the subtitles have them', () => {
    const p = toPhrases(parseWhisper({ result: { language: 'en' }, transcription: [{ offsets: { from: 0, to: 4000 }, text: ' Oh, man. Thank you.', tokens: [{ text: '[_BEG_]', offsets: { from: 0, to: 0 } }, { text: ' Oh', offsets: { from: 50, to: 570 } }, { text: ',', offsets: { from: 570, to: 1130 } }, { text: ' man', offsets: { from: 1220, to: 1700 } }, { text: '.', offsets: { from: 1700, to: 2210 } }, { text: ' Th', offsets: { from: 2490, to: 2600 } }, { text: 'ank', offsets: { from: 2600, to: 2790 } }, { text: ' you', offsets: { from: 2790, to: 3040 } }, { text: '.', offsets: { from: 3040, to: 4000 } }] }, { offsets: { from: 4000, to: 9000 }, text: ' [Music]' }] }).segments);
    assert.deepEqual(p, [{ startS: 0.05, endS: 1.7, text: 'Oh, man.' }, { startS: 2.49, endS: 3.04, text: 'Thank you.' }]);
  });
  it('takes the times from the subtitles by the numbers of the phrases, with a little air', () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ startS: i * 10, endS: i * 10 + 8, text: `phrase ${i + 1}` }));
    assert.equal(phraseText(long.slice(0, 2)).text, '[1|0] phrase 1\n[2|10] phrase 2');
    const m = phraseMoment({ found: true, first: 3, last: 5, speaker: 'hero', quote: 'q', reason: 'r' }, long);
    assert.deepEqual([m?.startS, m?.endS, m?.speaker], [19.85, 48.35, 'hero']);
    // One short sentence grows by what is said next.
    assert.equal(phraseMoment({ found: true, first: 1, last: 1, speaker: 'hero' }, long.map((p) => ({ ...p, endS: p.startS + 5 })))?.endS, 15.35);
    // The last short sentence of a video takes what was said before it.
    const end = [{ startS: 0, endS: 3, text: 'a' }, { startS: 3, endS: 8, text: 'b' }, { startS: 8, endS: 15, text: 'c' }];
    assert.deepEqual([phraseMoment({ found: true, first: 3, last: 3, speaker: 'hero' }, end)].map((x) => [x?.startS, x?.endS]), [[3, 15.35]]);
    // Over the limit of X it ends with a whole phrase.
    assert.equal(phraseMoment({ found: true, first: 1, last: 30, speaker: 'hero' }, long)?.endS, 138.35);
    for (const bad of [{ found: true, first: 4, last: 2 }, { found: true, first: 0, last: 2 }, { found: true, first: 3, last: 99 }, { found: false, first: 1, last: 3 }, null]) assert.equal(phraseMoment(bad, long.map((p) => ({ ...p, endS: p.startS + 5 }))), null);
  });
  it('does not repeat what the recogniser makes up in silence', () => {
    const same = Array.from({ length: 9 }, (_, i) => ({ offsets: { from: i * 1000, to: i * 1000 + 900 }, text: ' Thanks for watching!' }));
    assert.equal(parseWhisper({ transcription: same }).segments.length, 2);
  });
});

it('writes a time that can be changed with its fraction', () => {
  assert.deepEqual([75, 75.4, 19.85, 3723.05, 59.999].map(clockExact), ['1:15', '1:15.4', '0:19.85', '1:02:03.05', '1:00']);
});
