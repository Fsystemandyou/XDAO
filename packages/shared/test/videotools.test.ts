import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  editArgs, editFilter, joinArgs, joinList, joinPartArgs, joinTarget, linkArgs, mp3Args, parseEvery, parseStretches, parseVideoEdit, parseVideoSite, partArgs, partKind, partsOf, PLAIN_EDIT, readHeight,
  sameKind, splitEvery, youtubeCutArgs, type EditJob, type VideoEdit,
} from '../src/index';

const wide = { width: 1920, height: 1080 };
const job = (e: Partial<VideoEdit>): EditJob => ({ edit: { ...PLAIN_EDIT, ...e }, input: 'in.mp4', source: wide, hasAudio: true, resultS: 60, logo: null, captions: null, hook: null });

test('equal parts cover the whole video, and a tail under a second joins the part before', () => {
  assert.deepEqual(splitEvery(100, 30), [{ startS: 0, endS: 30 }, { startS: 30, endS: 60 }, { startS: 60, endS: 90 }, { startS: 90, endS: 100 }]);
  assert.deepEqual(splitEvery(60.4, 30), [{ startS: 0, endS: 30 }, { startS: 30, endS: 60.4 }]);
  assert.deepEqual(splitEvery(10, 30), [{ startS: 0, endS: 10 }]);
  assert.deepEqual(splitEvery(0, 30), []);
});

test('a length is read as the bot reads it', () => {
  assert.equal(parseEvery('40'), 40);
  assert.equal(parseEvery('90с'), 90);
  assert.equal(parseEvery('1:30'), 90);
  assert.equal(parseEvery('2 мин'), 120);
  assert.equal(parseEvery('1м30с'), 90);
  assert.equal(parseEvery('1m30s'), 90);
  for (const bad of ['', 'x', '0', '0.5', '3:00:00']) assert.equal(parseEvery(bad), null, bad);
});

test('several stretches, by commas or by lines; one unread spoils them all', () => {
  assert.deepEqual(parseStretches('0:15-0:45, 1:00-1:12'), [{ startS: 15, endS: 45 }, { startS: 60, endS: 72 }]);
  assert.deepEqual(parseStretches('1:00-1:20\n2:05-2:30'), [{ startS: 60, endS: 80 }, { startS: 125, endS: 150 }]);
  assert.deepEqual(parseStretches('1:00'), [{ startS: 60, endS: null }]);
  assert.equal(parseStretches('0:15-0:45, вот'), null);
  assert.equal(parseStretches(' , '), null);
});

test('stretches become parts of this video, or say why not', () => {
  assert.deepEqual(partsOf([{ startS: 50, endS: null }], 70), [{ startS: 50, endS: 70 }]);
  assert.deepEqual(partsOf([{ startS: 50, endS: 90 }], 70), [{ startS: 50, endS: 70 }]);
  assert.match(partsOf([{ startS: 80, endS: null }], 70) as string, /дальше конца/);
  assert.match(partsOf([{ startS: 69.5, endS: null }], 70) as string, /короче секунды/);
  assert.match(partsOf([], 70) as string, /ни одного/);
  assert.match(partsOf(Array.from({ length: 101 }, (_, i) => ({ startS: i, endS: i + 1 })), 200) as string, /больше 100/);
});

test('a part is cut frame-exact from its own stretch, without the source metadata', () => {
  const args = partArgs('in.mp4', { startS: 30, endS: 45.5 }, true, 'out.video');
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 6), ['-ss', '30', '-t', '15.5', '-i', 'in.mp4']);
  assert.ok(args.includes('libx264') && args.includes('aac'));
  assert.equal(args[args.indexOf('-map_metadata') + 1], '-1');
  assert.deepEqual(args.slice(-3), ['-f', 'mp4', 'out.video']);
  assert.ok(!partArgs('in.mp4', { startS: 0, endS: 5 }, false, 'o').includes('0:a:0'));
});

test('files alike are joined as they are; others are brought to the first one', () => {
  const probe = (w: number, fps = '30/1', audio = true) => ({ streams: [{ codec_type: 'video', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', width: w, height: 1080, r_frame_rate: fps }, ...(audio ? [{ codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 }] : [])] });
  const a = partKind(probe(1920))!;
  assert.ok(sameKind([a, partKind(probe(1920))!]));
  assert.ok(!sameKind([a, partKind(probe(1280))!]));
  assert.ok(!sameKind([a, partKind(probe(1920, '30/1', false))!]));
  assert.equal(partKind({ streams: [] }), null);
  assert.deepEqual(joinTarget({ ...a, width: 1279 }), { width: 1280, height: 1080, fps: '30/1' });
  assert.equal(joinTarget({ ...a, fps: '1000/1' }).fps, '30');
  const silent = joinPartArgs('in.mp4', { width: 1280, height: 720, fps: '30' }, false, 12.0004, 'p.mp4');
  assert.ok(silent.includes('anullsrc=r=48000:cl=stereo') && silent.includes('1:a:0'));
  assert.equal(silent[silent.indexOf('-t') + 1], '12');
  assert.ok(!silent.includes('-shortest'));
  assert.match(silent[silent.indexOf('-vf') + 1]!, /pad=1280:720/);
  assert.equal(joinList(["C:\\a\\it's.mp4", '/b.mp4']), "file 'C:/a/it'\\''s.mp4'\nfile '/b.mp4'\n");
  const join = joinArgs('list.txt', 'out.video');
  assert.deepEqual(join.slice(join.indexOf('-f'), join.indexOf('-f') + 6), ['-f', 'concat', '-safe', '0', '-i', 'list.txt']);
  assert.equal(join[join.indexOf('-c') + 1], 'copy');
});

test('the sound alone as MP3, on stdout', () => {
  const args = mp3Args('in.mp4');
  assert.ok(args.includes('libmp3lame'));
  assert.deepEqual(args.slice(-3), ['-f', 'mp3', 'pipe:1']);
});

test('quality: only the heights on offer, 1080 otherwise', () => {
  assert.equal(readHeight(720), 720);
  assert.equal(readHeight('2160'), 2160);
  assert.equal(readHeight(999), 1080);
  assert.equal(readHeight(undefined), 1080);
  const yt = youtubeCutArgs({ youtubeId: 'dQw4w9WgXcQ', startS: 0, endS: 10, height: 720 }, 'u', 'o');
  assert.equal(yt[yt.indexOf('-f') + 1], 'bv*[height<=720]+ba/b[height<=720]/b');
  const plain = youtubeCutArgs({ youtubeId: 'dQw4w9WgXcQ', startS: 0, endS: 10 }, 'u', 'o');
  assert.equal(plain[plain.indexOf('-f') + 1], 'bv*[height<=1080]+ba/b[height<=1080]/b');
});

test('only links to known video sites are fetched, and never by the catch-all reader', () => {
  assert.deepEqual(parseVideoSite('https://www.tiktok.com/@a/video/1'), { url: 'https://www.tiktok.com/@a/video/1', site: 'TikTok' });
  assert.equal(parseVideoSite('https://vm.tiktok.com/ZMabc/')?.site, 'TikTok');
  assert.equal(parseVideoSite('https://www.instagram.com/reel/abc/')?.site, 'Instagram');
  assert.equal(parseVideoSite('https://vk.com/video-1_2')?.site, 'VK');
  for (const bad of ['https://evil.com/tiktok.com', 'https://tiktok.com.evil.com/x', 'http://127.0.0.1/', 'file:///etc/passwd', 'https://user:pw@tiktok.com/x', 'https://tiktok.com:8443/x', 'not a link', 'https://youtube.com/watch?v=x']) {
    assert.equal(parseVideoSite(bad), null, bad);
  }
  const args = linkArgs('https://www.tiktok.com/@a/video/1', 720, 'o');
  assert.equal(args[args.indexOf('--ies') + 1], 'default,-generic');
  assert.equal(args.at(-1), 'https://www.tiktok.com/@a/video/1');
  assert.equal(args.at(-2), '--');
});

test('hue, tilt and voice are read in their limits and are untouched by default', () => {
  assert.deepEqual(parseVideoEdit({ ...PLAIN_EDIT, hue: 12, tilt: -3, pitch: 2 }), { ...PLAIN_EDIT, hue: 12, tilt: -3, pitch: 2 });
  const { hue: _h, tilt: _t, pitch: _p, ...older } = PLAIN_EDIT;
  assert.deepEqual(parseVideoEdit(older), PLAIN_EDIT);
  for (const bad of [{ hue: 31 }, { tilt: 6 }, { pitch: -5 }, { tilt: 1.5 }]) assert.equal(parseVideoEdit({ ...PLAIN_EDIT, ...bad }), null, JSON.stringify(bad));
  const plain = editFilter(job({}));
  assert.ok(!/hue=|rotate=/.test(plain));
  assert.ok(!(editArgs(job({}), 'o').join(' ').includes('rubberband')));
});

test('a tilt is brought closer just enough to leave no black corners', () => {
  const f = editFilter(job({ tilt: 5 }));
  assert.match(f, /rotate=0\.08727:ow=iw:oh=ih:c=black/);
  // cos 5° + 16/9 · sin 5°
  assert.match(f, /crop=w=iw\/1\.1511:h=ih\/1\.1511/);
  assert.match(editFilter(job({ hue: -20 })), /hue=h=-20/);
});

test('the voice moves before the tempo, which stays', () => {
  const args = editArgs(job({ pitch: 2, speed: 110 }), 'o');
  assert.equal(args[args.indexOf('-af') + 1], 'rubberband=pitch=1.12246,atempo=1.1');
});
