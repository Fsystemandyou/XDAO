import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { youtubeCutArgs } from '@xdao/shared';
import { needsSession } from '../src/auth';
import { readCookies } from '../src/clips/cookies';

const line = (domain: string, name: string) => [domain, 'TRUE', '/', 'TRUE', '1800000000', name, 'x'].join('\t');

describe('cookies of a YouTube account', () => {
  it('takes the file of the browser extension when it is signed in', () => {
    const got = readCookies(Buffer.from(`# Netscape HTTP Cookie File\r\n${line('.youtube.com', 'PREF')}\r\n#HttpOnly_${line('.youtube.com', '__Secure-3PSID')}\r\n`));
    assert.ok('text' in got);
    assert.ok(!got.text.includes('\r'));
  });

  it('says why another file is not taken', () => {
    const problem = (text: string) => {
      const got = readCookies(Buffer.from(text));
      return 'problem' in got ? got.problem : '';
    };
    assert.match(problem(''), /не файл cookies/);
    assert.match(problem('просто текст'), /не файл cookies/);
    assert.match(problem(line('.google.com', 'SID')), /нет cookies YouTube/);
    assert.match(problem(line('.youtube.com', 'PREF')), /вход в аккаунт не выполнен/);
  });

  it('are sent only by the operator', () => {
    assert.equal(needsSession('/api/youtube/cookies'), true);
    assert.equal(needsSession('/api/youtube/cookies/off'), true);
  });
});

describe('a stretch of YouTube', () => {
  it('is cut only when it is a stretch, and comes as MP4', () => {
    const part = youtubeCutArgs({ youtubeId: 'O1mADduBTE4', startS: 52, endS: 75 }, 'https://www.youtube.com/watch?v=O1mADduBTE4', 'w/video.%(ext)s');
    assert.deepEqual(part.slice(part.indexOf('--download-sections'), part.indexOf('--download-sections') + 2), ['--download-sections', '*52-75']);
    assert.equal(part[part.indexOf('--merge-output-format') + 1], 'mp4');
    assert.deepEqual(part.slice(-2), ['--', 'https://www.youtube.com/watch?v=O1mADduBTE4']);
    assert.ok(youtubeCutArgs({ youtubeId: 'O1mADduBTE4', startS: 52, endS: null }, 'u', 'o').includes('*52-inf'));
    assert.ok(!youtubeCutArgs({ youtubeId: 'O1mADduBTE4', startS: 0, endS: null }, 'u', 'o').includes('--download-sections'));
  });
});
