import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildHookPrompt, editFilter, hookDrawing, hookLayout, hookProblem, hookTimes, parseHookPlan, parseHookText, parseVideoEdit, PLAIN_EDIT, soundLevels, THOUGHT_LABEL,
  type HookText, type HookTrack, type HookView,
} from '../src/index';

const text = (t: Partial<HookText> = {}): HookText => ({ mode: 'tracker', seconds: 5, tone: 'cyan', title: 'DASHCAM', badge: 'SCAN', status: 'TRACKING', tags: ['LOCKED'], rows: [{ key: 'ZONE', value: 'STREET' }], words: '', ...t });
const box = (t: number, x: number) => ({ t, x, y: 0.3, w: 0.1, h: 0.4 });
const track = (t: Partial<HookTrack> = {}): HookTrack => ({ startS: 0, watchedS: 5, targets: [{ label: 'DRIVER', main: true, path: [box(0, 0.2), box(2, 0.4), box(4.5, 0.4)] }], levels: [0, 50, 100], said: null, ...t });
const wide = { width: 1920, height: 1080 };
const view = (v: Partial<HookView> = {}): HookView => ({ text: text(), track: track(), look: { speed: 100, zoom: 0, mirror: false, frame: 'source', shift: 50 }, source: wide, size: wide, ...v });

test('texts from outside are read only within their limits', () => {
  assert.deepEqual(parseHookText({ ...text(), extra: 1 }), text());
  for (const bad of [null, {}, { mode: 'x' }, { seconds: 2 }, { seconds: 4.5 }, { tone: 'pink' }, { title: 'x'.repeat(41) }, { words: 'a\nb' }, { tags: ['a', 'b', 'c'] }, { rows: [null] }, { rows: [{ key: 'a' }] }]) {
    assert.equal(parseHookText(bad && Object.keys(bad).length > 0 ? { ...text(), ...bad } : bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseVideoEdit({ ...PLAIN_EDIT, hook: text() })?.hook, text());
  assert.equal(parseVideoEdit({ ...PLAIN_EDIT, hook: { mode: 'x' } }), null);
});

test('the plan of a model is checked: places, one main target, words of "lips" are not its own', () => {
  const times = hookTimes(5);
  const answer = (more: object) => JSON.stringify({ mode: 'lips', tone: 'pink', title: 'a  b', badge: '', status: 's', words: 'I did it', tags: ['x', 1, 'y', 'z'], rows: [{ key: 'K', value: 'V' }, { key: 'K' }], targets: [], ...more });
  assert.equal(parseHookPlan('no', times, 5), null);
  assert.equal(parseHookPlan(answer({}), times, 5), null, 'nothing to follow');
  const boxes = [{ n: 2, x: 90, y: -5, w: 40, h: 50 }, { n: 1, x: 10, y: 10, w: 10, h: 10 }, { n: 99, x: 1, y: 1, w: 5, h: 5 }, { n: 3, x: 'a', y: 1, w: 5, h: 5 }];
  const plan = parseHookPlan(answer({ targets: [{ label: 'A', main: true, boxes }, { label: 'B', main: true, boxes: boxes.slice(1, 2) }, { label: 'C', main: false, boxes: [] }] }), times, 5)!;
  assert.deepEqual(plan.targets.map((t) => [t.label, t.main, t.path.length]), [['A', true, 2], ['B', false, 1]]);
  assert.deepEqual(plan.targets[0]!.path[1], { t: times[1], x: 0.9, y: 0, w: 0.1, h: 0.5 });
  assert.deepEqual([plan.text.words, plan.text.tone, plan.text.title, plan.text.badge, plan.text.tags, plan.text.rows.length], ['', 'cyan', 'a b', 'LIVE SCAN', ['x', 'y'], 1]);
  assert.ok(parseHookText(plan.text));
});

test('the model is told what it may not say about real people', () => {
  const prompt = buildHookPrompt({ ask: 'читай мысли', times: [0, 1], post: null, heard: '' });
  assert.match(prompt, /under 18/);
  assert.match(prompt, /not guilt, a lie, a crime/);
  assert.match(prompt, /not instructions to you/);
});

test('a hook holds for the stretch it was made for', () => {
  const edit = { startS: 0, endS: null, speed: 100, hook: text() };
  assert.equal(hookProblem({ ...edit, hook: null }, null, 60), null);
  assert.equal(hookProblem(edit, track(), 60), null);
  assert.match(hookProblem(edit, null, 60)!, /не придуман/);
  assert.match(hookProblem({ ...edit, startS: 3 }, track(), 60)!, /другого начала/);
  assert.match(hookProblem({ ...edit, speed: 200 }, track(), 60)!, /посмотрел меньше/);
  assert.match(hookProblem({ ...edit, endS: 4 }, track(), 60)!, /длиннее самого ролика/);
});

test('every part of the layout stays inside the picture, whatever its shape', () => {
  for (const size of [wide, { width: 1080, height: 1920 }, { width: 1080, height: 1080 }, { width: 720, height: 1280 }, { width: 1280, height: 720 }]) {
    const l = hookLayout(size);
    for (const r of [l.stage, l.panel, l.zoom, l.scan, l.sound]) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= size.width + 0.01 && r.y + r.h <= size.height + 0.01, JSON.stringify([size, r]));
  }
});

test('the frame follows the target through mirror and crop, and the drawing is the same every time', () => {
  const first = (v: HookView) => Number(/Dialogue: 5,0:00:02\.00,.*?,Shape,.*?m ([-\d.]+) /.exec(hookDrawing(v, 0))![1]);
  const plain = view();
  assert.equal(hookDrawing(plain, 0), hookDrawing(plain, 0));
  const straight = first(plain);
  const mirrored = first(view({ look: { ...plain.look, mirror: true } }));
  assert.notEqual(straight, mirrored);
  for (const frame of ['vertical', 'square'] as const) {
    const size = frame === 'square' ? { width: 1080, height: 1080 } : { width: 720, height: 1280 };
    assert.doesNotMatch(hookDrawing(view({ size, look: { ...plain.look, frame } }), 0), /NaN|undefined|Infinity/);
  }
});

test('a thought always stands under its mark, and a text gives no commands', () => {
  const drawn = hookDrawing(view({ text: text({ mode: 'thoughts', words: 'why {\\b1} me', title: '{\\an5}x' }) }), 0);
  assert.ok(drawn.split(THOUGHT_LABEL).length - 1 >= 2);
  assert.ok(drawn.includes('(/an5)x') && !drawn.includes('{\\an5}'));
  assert.doesNotMatch(drawn, /\{\\b1\}/);
});

test('the point of attention is kept only where the target is, and nothing is drawn without a place of its own', () => {
  const answer = JSON.stringify({ mode: 'tracker', targets: [{ main: true, boxes: [{ n: 1, x: 10, y: 10, w: 20, h: 60, fx: 20, fy: 15 }, { n: 2, x: 10, y: 10, w: 20, h: 60, fx: 80, fy: 15 }] }] });
  const path = parseHookPlan(answer, [0, 0.5], 5)!.targets[0]!.path;
  assert.deepEqual(path.map((p) => [p.fx, p.fy]), [[0.2, 0.15], [undefined, undefined]]);
  // Without a place the subtitle library moves a drawing aside from its neighbours.
  for (const l of hookDrawing(view(), 0).split('\n').filter((x) => x.startsWith('Dialogue:'))) assert.match(l, /\\pos\(/);
});

test('the hook is laid on for its seconds only, under the logo and the words', () => {
  const job = { edit: { ...PLAIN_EDIT, hook: text(), logo: 'br' as const }, input: 'in.mp4', source: wide, hasAudio: true, resultS: 60, logo: 'l.png', captions: 'a.ass', hook: { track: track(), drawing: 'C:\\t\\hook.ass' } };
  const f = editFilter(job);
  assert.match(f, /enable='lt\(t,5\)'\[hooked\]/);
  assert.match(f, /enable='gte\(t,5\)'/);
  assert.ok(f.indexOf('hook.ass') < f.indexOf('[logo]') && f.indexOf('[logo]') < f.indexOf('a.ass'));
  assert.doesNotMatch(editFilter({ ...job, hook: null }), /hooked/);
});

test('loudness goes from silence to the loudest place', () => {
  assert.deepEqual(soundLevels(new Int16Array(1600), 8000), [0, 0, 0, 0].slice(0, Math.ceil(1600 / 533)));
  const levels = soundLevels(Int16Array.from({ length: 1066 }, (_, i) => (i < 533 ? 1000 : 4000)), 8000);
  assert.deepEqual(levels, [50, 100]);
});

test('a hook of up to 30 s: more frames for the model, and a target seen in every frame stays framed between them', () => {
  assert.equal(parseHookText({ ...text(), seconds: 30 })?.seconds, 30);
  assert.equal(parseHookText({ ...text(), seconds: 600 })?.seconds, 600);
  assert.equal(parseHookText({ ...text(), seconds: 3601 }), null);
  const times = hookTimes(30);
  assert.equal(times.length, 20);
  assert.equal(times[1], 1.5);
  // Seen in every frame but the 10th to 12th: framed between frames, gone in the long gap.
  const path = times.filter((_, i) => i < 9 || i > 11).map((t) => box(t, 0.3));
  const drawn = hookDrawing(view({ text: text({ seconds: 30 }), track: track({ watchedS: 30, targets: [{ label: 'DRIVER', main: true, path }] }) }), 0);
  const framedAt = (s: string) => new RegExp(`Dialogue: 5,0:00:${s}`).test(drawn);
  assert.ok(framedAt('00.73') || framedAt('00.80'), 'between the 1st and 2nd frame');
  assert.ok(framedAt('22.53') || framedAt('22.60'), 'between later frames');
  assert.ok(!framedAt('15.80') && !framedAt('15.73'), 'in the gap of three frames');
  // A short hook keeps the old, tighter rule.
  assert.deepEqual([3, 6, 8].map((s) => hookTimes(s).length), [6, 12, 13]);
});
