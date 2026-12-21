import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIO_PEOPLE_MAX, bioConcat, bioMuxArgs, bioPeople, bioPerson, bioPieces, bioPlan, bioRanges, bioRangesText, parseStretches, readKeyframes } from '../src/index';

test('the seconds asked for: in order, overlapping and touching ones as one, within the video', () => {
  const got = bioRanges(parseStretches('0:45-0:55, 0:00-0:10, 0:09-0:12, 0:12.3-0:14')!, 60);
  assert.deepEqual(got, [{ startS: 0, endS: 14 }, { startS: 45, endS: 55 }]);
  assert.equal(bioRangesText(got as { startS: number; endS: number }[]), '0:00-0:14, 0:45-0:55');
  assert.deepEqual(bioRanges(parseStretches('0:50')!, 60), [{ startS: 50, endS: 60 }]);
  assert.equal(bioRanges(parseStretches('1:10-1:20')!, 60), 'Один из отрезков начинается дальше конца ролика.');
  assert.match(bioRanges(Array.from({ length: 21 }, (_, i) => ({ startS: i * 2, endS: i * 2 + 1 })), 100) as string, /Не больше 20/);
});

test('only the pieces between key frames around the seconds are made anew, the rest is listed for copying', () => {
  const keys = readKeyframes('0.066733,0.000000,K__\n0.033367,0.033367,___\n2.002000,1.935267,K__\n4.004000,3.937267,K_\n6.006000,5.939267,K__\n8.008000,7.941267,K__\n');
  assert.deepEqual(keys.map((k) => k.pts), [0.066733, 2.002, 4.004, 6.006, 8.008]);
  keys[0] = { pts: 0, dts: 0 };
  const pieces = bioPieces([{ startS: 2.5, endS: 3.5 }, { startS: 4.2, endS: 5 }, { startS: 8.5, endS: 9 }], keys, 10);
  assert.deepEqual(pieces, [
    { fromS: 2.002, toS: 6.006, cutS: 1.935267, ranges: [{ startS: 2.5, endS: 3.5 }, { startS: 4.2, endS: 5 }] },
    { fromS: 8.008, toS: 10, cutS: 7.941267, ranges: [{ startS: 8.5, endS: 9 }] },
  ]);
  const list = bioConcat(pieces, 10, 'C:\\w\\copy.mp4', (i) => `C:/w/piece${i}.mp4`);
  assert.equal(list, [
    'ffconcat version 1.0',
    // The copy stops where the first key frame of the piece is decoded: that frame is the piece's own.
    "file 'C:/w/copy.mp4'", 'inpoint 0.000000', 'outpoint 1.935267', 'duration 2.002000',
    "file 'C:/w/piece0.mp4'",
    "file 'C:/w/copy.mp4'", 'inpoint 6.006000', 'outpoint 7.941267', 'duration 2.002000',
    "file 'C:/w/piece1.mp4'",
  ].join('\n') + '\n');
  // From the very start to past the last key frame: nothing is left to copy.
  assert.equal(bioConcat(bioPieces([{ startS: 0, endS: 9.5 }], keys, 10), 10, 'c.mp4', () => 'p.mp4'), "ffconcat version 1.0\nfile 'p.mp4'\n");
});

const probe = (v: Record<string, unknown> = {}, format = 'mov,mp4,m4a,3gp,3g2,mj2') => ({
  streams: [
    { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080, r_frame_rate: '30000/1001', avg_frame_rate: '30000/1001', time_base: '1/30000', color_space: 'bt709', color_primaries: 'bt709', color_transfer: 'bt709', ...v },
    { codec_type: 'audio', bit_rate: '128000' },
  ],
  format: { format_name: format },
});

test('a plain H.264 MP4 is copied around the pieces; anything else goes through the encoder once', () => {
  const plan = bioPlan(probe())!;
  assert.equal(plan.copy, true);
  assert.equal(plan.fps, '30000/1001');
  assert.equal(plan.matrix, 'bt709');
  assert.deepEqual(plan.tags, ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']);
  assert.equal(plan.timescale, '30000');
  assert.equal(plan.audioKbps, 192);
  for (const [v, why] of [[{ codec_name: 'vp9' }, /vp9/], [{ pix_fmt: 'yuv420p10le' }, /пиксели/], [{ side_data_list: [{ rotation: -90 }] }, /повёрнут/], [{ avg_frame_rate: '24/1' }, /плавает/]] as const) {
    const p = bioPlan(probe(v as Record<string, unknown>))!;
    assert.equal(p.copy, false);
    assert.match(p.why!, why);
  }
  assert.deepEqual([bioPlan(probe({ side_data_list: [{ rotation: 90 }] }))!.width, bioPlan(probe({ side_data_list: [{ rotation: 90 }] }))!.height], [1080, 1920]);
  assert.equal(bioPlan(probe({}, 'matroska,webm'))!.copy, false);
  assert.equal(bioPlan({ streams: [{ codec_type: 'audio' }] }), null);
});

test('the sound of the source is copied, or the scan sounds are mixed in under it', () => {
  const plain = bioMuxArgs({ video: 'list.txt', list: true, source: 'in.mp4', hasAudio: true, audioKbps: 192, durationS: 60, sfx: [] }, 'out.mp4');
  assert.deepEqual(plain.slice(plain.indexOf('-map')), ['-map', '0:v:0', '-c:v', 'copy', '-map', '1:a:0', '-c:a', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', 'out.mp4']);
  assert.ok(plain.includes('concat'));
  const mixed = bioMuxArgs({ video: 'p.mp4', list: false, source: 'in.mp4', hasAudio: true, audioKbps: 256, durationS: 60, sfx: [{ path: 's0.wav', atS: 2.5 }, { path: 's1.wav', atS: 40 }] }, 'out.mp4');
  const graph = mixed[mixed.indexOf('-filter_complex') + 1]!;
  assert.match(graph, /\[2:a\].*adelay=delays=2500:all=1\[s0\]/);
  assert.match(graph, /\[3:a\].*adelay=delays=40000:all=1\[s1\]/);
  assert.match(graph, /\[a0\]\[s0\]\[s1\]amix=inputs=3:duration=first:dropout_transition=0:normalize=0\[a\]/);
  assert.ok(!mixed.includes('concat'));
  assert.equal(mixed[mixed.indexOf('-b:a') + 1], '256k');
  const silent = bioMuxArgs({ video: 'p.mp4', list: false, source: 'in.mp4', hasAudio: false, audioKbps: 192, durationS: 12, sfx: [{ path: 's0.wav', atS: 0 }] }, 'out.mp4');
  assert.match(silent[silent.indexOf('-filter_complex') + 1]!, /amix=inputs=1:duration=longest.*apad\[a\]/);
  assert.equal(silent[silent.indexOf('-t') + 1], '12.000');
});

test('made-up game profiles come out the same for a seed, different from each other, and are checked when typed', () => {
  const a = bioPeople(42);
  assert.deepEqual(a, bioPeople(42));
  assert.notDeepEqual(a, bioPeople(43));
  assert.equal(a.length, BIO_PEOPLE_MAX);
  assert.equal(new Set(a.map((p) => p.name.split(' ')[0])).size, a.length);
  for (const p of a) {
    assert.equal(bioPerson(p) && typeof bioPerson(p), 'object');
    assert.ok(p.age >= 19 && p.age <= 34 && p.match >= 94 && p.match <= 99.6);
  }
  assert.deepEqual(bioPerson({ name: '  ruby   sinclair ', age: 22, ig: '@Ruby.Sinclair', match: 97.84 }), { name: 'RUBY SINCLAIR', age: 22, ig: 'ruby.sinclair', match: 97.8 });
  assert.equal(typeof bioPerson({ name: 'Руби', age: 22, ig: 'ruby', match: 97 }), 'string');
  assert.equal(typeof bioPerson({ name: 'RUBY', age: 22.5, ig: 'ruby', match: 97 }), 'string');
  assert.equal(typeof bioPerson({ name: 'RUBY', age: 22, ig: 'ruby sinclair', match: 97 }), 'string');
});
