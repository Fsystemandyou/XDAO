import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPlain, parseClipStyle, pictureKind, PLAIN_STYLE, styleArgs, styleFilter, type ClipStyle } from '../src/index';

const wide = { width: 1280, height: 720 };
const style = (s: Partial<ClipStyle>): ClipStyle => ({ ...PLAIN_STYLE, ...s });

test('settings from outside are read only when every one is in its limits', () => {
  assert.deepEqual(parseClipStyle({ ...PLAIN_STYLE, extra: 1 }), PLAIN_STYLE);
  assert.deepEqual(parseClipStyle({ ...PLAIN_STYLE, byFace: false }), PLAIN_STYLE);
  assert.equal(parseClipStyle({ ...PLAIN_STYLE, byFace: true })?.byFace, true);
  assert.equal(parseClipStyle({ ...PLAIN_STYLE, byFace: 'yes' }), null);
  for (const bad of [null, 'x', {}, { ...PLAIN_STYLE, frame: 'square' }, { ...PLAIN_STYLE, logo: 'x;y' }, { ...PLAIN_STYLE, shift: 101 }, { ...PLAIN_STYLE, shift: 1.5 }, { ...PLAIN_STYLE, contrast: '10' }, { ...PLAIN_STYLE, brightness: NaN }, { ...PLAIN_STYLE, logoSize: 90 }]) {
    assert.equal(parseClipStyle(bad), null, JSON.stringify(bad));
  }
});

test('plain means no work: the shift and the logo size alone change nothing', () => {
  assert.equal(isPlain(style({ shift: 10, logoSize: 30 })), true);
  assert.equal(isPlain(style({ frame: 'vertical' })), false);
  assert.equal(isPlain(style({ logo: 'br' })), false);
  assert.equal(isPlain(style({ saturation: 5 })), false);
});

test('an upright frame is cut at the chosen place and comes out 720x1280', () => {
  const f = styleFilter(style({ frame: 'vertical', shift: 25 }), wide);
  assert.match(f, /x='\(iw-ow\)\*0\.25'/);
  assert.match(f, /scale=720:1280/);
  assert.doesNotMatch(f, /eq=|overlay/);
});

test('the logo goes to its corner after the colours, sized by the finished frame', () => {
  const f = styleFilter(style({ logo: 'br', logoSize: 20, contrast: 10 }), wide);
  assert.match(f, /scale=w=256:/);
  assert.match(f, /overlay=x=W-w-29:y=H-h-29/);
  assert.ok(f.indexOf('eq=') < f.indexOf('overlay='));
  assert.match(styleFilter(style({ logo: 'tl', logoSize: 20, frame: 'vertical' }), wide), /scale=w=144:.*overlay=x=29:y=29/);
});

test('the same settings give the same command', () => {
  const job = { style: style({ logo: 'tr', brightness: -10 }), input: 'in.mp4', ...wide, logo: 'logo.png', output: 'out.mp4' };
  assert.deepEqual(styleArgs(job), styleArgs(job));
  assert.equal(styleArgs(job).filter((a) => a === '-i').length, 2);
  assert.equal(styleArgs({ ...job, style: style({ brightness: 5 }) }).filter((a) => a === '-i').length, 1);
});

test('a picture is known by its bytes', () => {
  assert.equal(pictureKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10])), 'png');
  assert.equal(pictureKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(pictureKind(Buffer.from('RIFF0000WEBPVP8 ')), 'webp');
  assert.equal(pictureKind(Buffer.from('<svg onload="x">')), null);
  assert.equal(pictureKind(Buffer.alloc(0)), null);
});
