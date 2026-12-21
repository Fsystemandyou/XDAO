import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { helperJob } from '@xdao/shared';
import { needsSession } from '../src/auth';
import { readCut, whyNot } from '../src/videos/helper';

const run = readFileSync(new URL('../../../tools/mac-helper/run.sh', import.meta.url), 'utf8');

describe('the program that fetches from YouTube', () => {
  it('is told the stretch in one line, which it takes apart by spaces', () => {
    assert.equal(helperJob(7, { youtubeId: 'O1mADduBTE4', startS: 535.92, endS: 588.08 }), '7 O1mADduBTE4 535.92 588.08');
    assert.equal(helperJob(7, { youtubeId: 'O1mADduBTE4', startS: 0, endS: null }), '7 O1mADduBTE4 0 inf');
    assert.ok(run.includes('read -r id video from to'));
  });

  it('is given only a video number and a sensible stretch', () => {
    assert.deepEqual(readCut({ youtubeId: 'O1mADduBTE4', startS: 5, endS: 9 }), { youtubeId: 'O1mADduBTE4', startS: 5, endS: 9 });
    for (const bad of [null, {}, { youtubeId: 'x; rm -rf ~', startS: 0, endS: null }, { youtubeId: 'O1mADduBTE4', startS: 9, endS: 5 }, { youtubeId: 'O1mADduBTE4', startS: 0, endS: 8000 }]) assert.equal(readCut(bad), null);
  });

  it('opens its own addresses without a session, and no others', () => {
    for (const own of ['install.sh', 'run.sh', 'next', ':id/file', ':id/fail']) assert.equal(needsSession(`/api/helper/${own}`), false, own);
    for (const ours of ['state', 'key', 'off']) assert.equal(needsSession(`/api/helper/${ours}`), true, ours);
  });

  it('says in words why a video did not come', () => {
    assert.match(whyNot("ERROR: [youtube] abc: Sign in to confirm you're not a bot."), /не отдаёт/);
    assert.match(whyNot('ERROR: [youtube] abc: Video unavailable'), /закрыт или удалён/);
    assert.match(whyNot(''), /таймкоды/);
    assert.equal(whyNot('ERROR: [generic] Something odd'), 'Ролик не скачался: Something odd');
  });

  it('uses nothing the bash of macOS does not know', () => {
    assert.doesNotMatch(run, /mapfile|readarray|declare -A|\$\{\w+,,|\$\{\w+\^\^|&>>/);
  });
});
