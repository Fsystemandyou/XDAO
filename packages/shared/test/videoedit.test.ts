import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  atSpeed, captionLines, captionsFile, editArgs, editFilter, editLength, editPreviewArgs, editProblem, editSize, lookOf, parseEditLook, parseStretch, parseVideoEdit,
  PLAIN_EDIT, progressSeconds, shownSize, VIDEO_PRESETS, withPreset, type EditJob, type VideoEdit,
} from '../src/index';

const wide = { width: 1920, height: 1080 };
const edit = (e: Partial<VideoEdit>): VideoEdit => ({ ...PLAIN_EDIT, ...e });
const job = (e: Partial<VideoEdit>, more: Partial<EditJob> = {}): EditJob => ({ edit: edit(e), input: 'in.mp4', source: wide, hasAudio: true, resultS: 60, logo: null, captions: null, hook: null, ...more });

test('settings from outside are read only when every one is in its limits', () => {
  assert.deepEqual(parseVideoEdit({ ...PLAIN_EDIT, extra: 1 }), PLAIN_EDIT);
  for (const bad of [null, 'x', {}, { startS: -1 }, { startS: 5, endS: 5 }, { speed: 49 }, { speed: 201 }, { zoom: 1.5 }, { mirror: 1 }, { frame: 'x;y' }, { contrast: '5' }, { grain: NaN }, { logo: 'x' }, { title: 'x'.repeat(121) }, { titlePlace: 'left' }, { fit: 'x' }, { volume: 201 }, { fadeS: 1.5 }, { titleS: 11 }, { warmth: 51 }]) {
    const raw = typeof bad === 'object' && bad !== null && Object.keys(bad).length > 0 ? { ...PLAIN_EDIT, ...bad } : bad;
    assert.equal(parseVideoEdit(raw), null, JSON.stringify(bad));
  }
});

test('a preset keeps the look only, and leaves the choices made apart from it', () => {
  const mine = edit({ startS: 3, endS: 9, title: 'Заголовок', logo: 'br', frame: 'vertical', subtitles: true, mirror: true });
  const look = lookOf(mine);
  assert.equal('title' in look || 'startS' in look || 'endS' in look, false);
  assert.deepEqual(parseEditLook(look), look);
  const strong = withPreset(mine, VIDEO_PRESETS[2]!.look);
  assert.deepEqual([strong.startS, strong.title, strong.logo, strong.frame, strong.subtitles, strong.mirror], [3, 'Заголовок', 'br', 'vertical', true, false]);
  for (const p of VIDEO_PRESETS) assert.ok(parseVideoEdit(withPreset(PLAIN_EDIT, p.look)), p.name);
});

test('the length follows the stretch and the speed', () => {
  assert.deepEqual(editLength(edit({ startS: 10, endS: 30, speed: 200 }), 60), { takenS: 20, resultS: 10 });
  assert.equal(editLength(edit({ startS: 10, endS: 99 }), 60).takenS, 50);
  assert.equal(editProblem(edit({}), 60), null);
  assert.match(editProblem(edit({ startS: 60 }), 60)!, /дальше конца/);
  assert.match(editProblem(edit({ endS: 0.5 }), 60)!, /короче секунды/);
  assert.match(editProblem(edit({}), 601)!, /длиннее 10 минут/);
});

test('an upright source stays large, every size is even', () => {
  assert.deepEqual(editSize(edit({}), { width: 1080, height: 1920 }), { width: 1080, height: 1920 });
  assert.deepEqual(editSize(edit({}), { width: 3840, height: 2160 }), { width: 1920, height: 1080 });
  assert.deepEqual(editSize(edit({ frame: 'vertical' }), wide), { width: 720, height: 1280 });
  assert.deepEqual(editSize(edit({ frame: 'square' }), wide), { width: 1080, height: 1080 });
  for (const source of [{ width: 853, height: 481 }, { width: 405, height: 721 }]) {
    for (const frame of ['source', 'vertical', 'square'] as const) {
      const s = editSize(edit({ frame }), source);
      assert.equal((s.width % 2) + (s.height % 2), 0);
    }
  }
});

test('untouched settings add no filter of their own, and the same settings give the same command', () => {
  assert.doesNotMatch(editFilter(job({})), /eq=|hflip|noise|unsharp|vignette|setpts|crop|overlay|ass=/);
  const all = job({ zoom: 10, mirror: true, grain: 50, vignette: 50, sharpness: 50, contrast: 5, speed: 150, logo: 'br' }, { logo: 'l.png', captions: 'C:\\t\\a.ass' });
  assert.deepEqual(editArgs(all, 'o.mp4'), editArgs(all, 'o.mp4'));
  const f = editFilter(all);
  assert.match(f, /noise=alls=15:allf=t:all_seed=1/);
  assert.match(f, /setpts=PTS\*100\/150/);
  assert.ok(f.indexOf('eq=') < f.indexOf('overlay=') && f.indexOf('overlay=') < f.indexOf('ass='));
  assert.ok(f.includes(String.raw`ass=filename='C\:/t/a.ass'`));
  assert.ok(editArgs(all, 'o.mp4').includes('atempo=1.5'));
  assert.equal(editArgs(job({}, { hasAudio: false }), 'o.mp4').includes('0:a:0'), false);
  assert.doesNotMatch(editPreviewArgs(all, 3, 'o.jpg').join(' '), /PTS\*100|fps=/);
});

test('a phone video is measured as it is shown', () => {
  const streams = (side: unknown) => ({ streams: [{ codec_type: 'audio' }, { codec_type: 'video', width: 1920, height: 1080, side_data_list: side }] });
  assert.deepEqual(shownSize(streams([{ rotation: -90 }])), { width: 1080, height: 1920 });
  assert.deepEqual(shownSize(streams([{ rotation: 180 }])), wide);
  assert.deepEqual(shownSize(streams(undefined)), wide);
  assert.equal(shownSize({ streams: [] }), null);
  assert.equal(shownSize(null), null);
});

test('subtitles break at a pause, at the end of a sentence and when long', () => {
  const w = (at: number, to: number, text: string) => ({ at, to, text });
  const lines = captionLines([{ startS: 0, endS: 6, text: '', words: [w(0, 0.4, 'One'), w(0.4, 0.8, 'two.'), w(0.9, 1.2, 'Three'), w(3, 3.4, 'four'), w(3.4, 3.8, 'fiveandlonger')] }], 12);
  assert.deepEqual(lines.map((l) => l.text), ['One two.', 'Three', 'four', 'fiveandlonger']);
  lines.slice(1).forEach((l, i) => assert.ok(lines[i]!.endS <= l.startS));
  assert.deepEqual(captionLines([{ startS: 2, endS: 4, text: 'a b' }], 24), [{ startS: 2, endS: 4, text: 'a b' }]);
  assert.deepEqual(atSpeed([{ startS: 2, endS: 4, text: 'a' }], 200), [{ startS: 1, endS: 2, text: 'a' }]);
});

test('a text cannot give commands to the subtitle file', () => {
  assert.equal(captionsFile(edit({ title: '  ' }), wide, 10, []), null);
  const file = captionsFile(edit({ title: '{\\b1}Раз\nDialogue: два' }), wide, 65.5, [{ startS: 61.25, endS: 62, text: 'слово' }])!;
  assert.ok(file.includes(String.raw`Title,,0,0,0,,(/b1)Раз\NDialogue: два`));
  assert.equal(file.split('\n').filter((l) => l.startsWith('Dialogue:')).length, 2);
  assert.ok(file.includes('0:01:01.25,0:01:02.00,Words'));
});

test('settings kept before the new ones were there are still read', () => {
  const { fit: _f, warmth: _w, titleS: _t, volume: _v, fadeS: _s, ...old } = edit({ contrast: 5, title: 'Раз' });
  assert.deepEqual(parseVideoEdit(old), edit({ contrast: 5, title: 'Раз' }));
});

test('a blurred background keeps the whole picture', () => {
  const e = edit({ frame: 'vertical', fit: 'blur' });
  assert.deepEqual(editSize(e, wide), { width: 1080, height: 1920 });
  const f = editFilter(job({ frame: 'vertical', fit: 'blur' }));
  assert.match(f, /gblur=.*overlay=x=\(W-w\)\/2/);
  assert.doesNotMatch(f, /crop=w='min/);
  assert.doesNotMatch(editFilter(job({ fit: 'blur' })), /gblur/);
  const hook = { mode: 'tracker' } as unknown as VideoEdit['hook'];
  assert.match(editProblem({ ...e, hook }, 60)!, /размытым фоном/);
  assert.equal(editProblem({ ...e, fit: 'crop', hook }, 60), null);
});

test('the sound and the end follow their settings', () => {
  const sound = (e: Partial<VideoEdit>, resultS = 60) => { const a = editArgs(job(e, { resultS }), 'o.mp4'); return a.includes('0:a:0') ? (a[a.indexOf('-af') + 1] && a.includes('-af') ? a[a.indexOf('-af') + 1] : '') : null; };
  assert.equal(sound({}), '');
  assert.equal(sound({ volume: 0 }), null);
  assert.equal(sound({ speed: 150, volume: 120, fadeS: 2 }), 'atempo=1.5,volume=1.2,alimiter=limit=0.97,afade=t=out:st=58.000:d=2.000');
  assert.match(editFilter(job({ fadeS: 3 }, { resultS: 2 })), /fade=t=out:st=1\.000:d=1\.000/);
  assert.match(editFilter(job({ warmth: 20 })), /colorbalance=rm=0\.1:bm=-0\.1/);
});

test('a title may leave before the end', () => {
  assert.match(captionsFile(edit({ title: 'Раз', titleS: 3 }), wide, 60, [])!, /0:00:00\.00,0:00:03\.00,Title/);
  assert.match(captionsFile(edit({ title: 'Раз' }), wide, 60, [])!, /0:00:00\.00,0:01:01\.00,Title/);
});

test('a stretch typed beside a link', () => {
  assert.deepEqual(parseStretch('0:15-1:20'), { startS: 15, endS: 80 });
  assert.deepEqual(parseStretch(' 1:02:03.5 – 1:02:10 '), { startS: 3723.5, endS: 3730 });
  assert.deepEqual(parseStretch('12-40,5'), { startS: 12, endS: 40.5 });
  assert.deepEqual(parseStretch('0:15'), { startS: 15, endS: null });
  for (const bad of ['', 'abc', '1:20-0:15', '0:15-', '0:75', '1-2-3', '0:10-9:00:00']) assert.equal(parseStretch(bad), null, bad);
});

test('how far ffmpeg has come', () => {
  assert.equal(progressSeconds('out_time_us=1500000\nprogress=continue\nout_time_us=2500000\n'), 2.5);
  assert.equal(progressSeconds('out_time_us=N/A\n'), null);
});
