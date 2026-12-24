import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMerge, newChoices, storyOrder, nameDate, useless, isSafeCut, study, naturalShape, likeness, loudnessGain } from './merge-helpers.mjs';
import { mergeBlock, loudness, SoundTrace, duckAt } from '../../public/js/sound.js';
import { clip, photo, say, T0, MIN } from './merge-helpers.mjs';

const names = (m) => m.files.map((f) => f.id);
const why = (m, id) => m.files.find((f) => f.id === id).parts.filter((p) => p.why).map((p) => p.why);
const film = (items, c = {}) => makeMerge(items, { ...newChoices(), ...c });

/** Each file is one block of passages, in their own order, and the film has no holes. */
function coherent(m, items) {
  const seen = [];
  m.segs.forEach((s, i) => {
    if (seen.at(-1) !== s.item) { assert.ok(!seen.includes(s.item), `${s.item} comes back after another file`); seen.push(s.item); }
    const p = m.segs[i - 1];
    if (!p) { assert.equal(s.start, 0); return; }
    assert.ok(Math.abs(p.start + p.dur - s.tdur - s.start) < 1e-6, 'no hole and no unwanted overlap');
    if (p.item === s.item) assert.ok(s.src >= p.src + p.dur - 0.05, 'passages stay in order');
  });
  for (const s of m.segs) {
    const it = items.find((i) => i.id === s.item);
    if (it.kind === 'photo') continue;
    assert.ok(s.src === 0 || Math.abs(s.src * it.fps - Math.round(s.src * it.fps)) < 1e-6, 'starts on a picture');
    assert.ok(isSafeCut(it, s.src), `${s.item} starts inside a word at ${s.src}`);
    assert.ok(isSafeCut(it, s.src + s.dur) || s.src + s.dur > it.dur - 0.05, `${s.item} ends inside a word at ${s.src + s.dur}`);
  }
}

test('dates in file names', () => {
  assert.equal(nameDate('VID_20260801_101530.mp4'), +new Date(2026, 7, 1, 10, 15, 30));
  assert.equal(nameDate('2026-08-01 10.15.30.mov'), +new Date(2026, 7, 1, 10, 15, 30));
  assert.ok(nameDate('VID-20260801-WA0004.mp4') > nameDate('VID-20260801-WA0003.mp4'));
  assert.equal(nameDate('IMG_0042.MOV'), null);
  assert.equal(nameDate('clip-12345678901.mp4'), null);
});

test('story order: date inside, then in the name, then of the file, then the number in the name', () => {
  const a = clip('a', 5, { name: 'IMG_0009.mp4', date: T0 + 20 * MIN });
  const b = clip('b', 5, { name: 'IMG_0010.mp4', date: T0 });
  const c = clip('c', 5, { name: `VID_${stamp(T0 + 10 * MIN)}.mp4`, date: T0 + 9e9, dateFrom: 'file' });
  const d = clip('d', 5, { name: 'other.mp4', date: T0 + 30 * MIN, dateFrom: 'file' });
  assert.deepEqual(storyOrder([d, a, c, b]), ['b', 'c', 'a', 'd']);
  // The phone handed over fresh copies: their dates are the moment of the choice.
  const now = T0 + 1e9;
  const fresh = (id, name) => clip(id, 5, { name, date: now - 2000, dateFrom: 'file', chosen: now });
  assert.deepEqual(storyOrder([fresh('x', 'clip 10.mp4'), fresh('y', 'clip 2.mp4'), fresh('z', 'Clip 1.mp4')]), ['z', 'y', 'x']);
  assert.deepEqual(storyOrder([fresh('n', 'IMG_0011.mp4'), a, b]), ['b', 'n', 'a']);
});
const stamp = (t) => { const d = new Date(t); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

test('files stay whole and in order; nothing is interleaved', () => {
  const items = [clip('c', 12, { date: T0 + 9 * MIN, look: 3 }), clip('a', 30, { date: T0, look: 1, sound: say(30) }), photo('p', { date: T0 + 5 * MIN, look: 9 }), clip('b', 8, { date: T0 + 2 * MIN, look: 2 })];
  const m = film(items);
  assert.deepEqual(m.segs.map((s) => s.item), ['a', 'b', 'p', 'c']);
  assert.ok(Math.abs(m.duration - 54) < 0.2, `everything is there: ${m.duration}`);
  coherent(m, items);
});

test('useless parts go, with a reason: dark start, shaken end, long still silence', () => {
  const s = say(40, [[3, 6], [6.6, 9], [30, 33], [33.7, 37]]);
  const it = clip('a', 40, { sound: s, at: (t) => (t < 2 ? { bad: 'dark' } : t >= 38 ? { motion: 0.3, blurry: true, sharp: 0.1 } : t > 10 && t < 29 ? { motion: 0, peak: 0.001 } : {}) });
  const u = useless(it);
  assert.deepEqual(u.map((x) => x.why), ['dark', 'still', 'shaky']);
  assert.ok(u[0].a === 0 && u[0].b >= 2 && u[0].b < 3);
  assert.ok(u[1].a > 9 && u[1].a < 13 && u[1].b > 26 && u[1].b < 30);
  assert.ok(u[2].a > 37 && u[2].b === 40);
  coherent(film([it]), [it]);
});

test('speech in the dark is kept; a still picture with sound or with a detail that moves is kept', () => {
  const dark = clip('a', 20, { sound: say(20), at: (t) => (t > 5 && t < 12 ? { bad: 'dark' } : {}) });
  const lost = useless(dark).reduce((n, x) => n + x.b - x.a, 0);
  assert.ok(lost < 1.5, `${lost}`);
  const concert = clip('b', 30, { sound: hum(30, 0.1), at: () => ({ motion: 0, peak: 0 }) });
  assert.deepEqual(useless(concert), []);
  const bird = clip('c', 30, { sound: hum(30, 0.002), at: () => ({ motion: 0.001, peak: 0.03 }) });
  assert.deepEqual(useless(bird), []);
});
const hum = (dur, level) => ({ level: new Float32Array(dur * 50).fill(level), power: new Float32Array(dur * 50).fill(level ** 2 * 2), speech: new Float32Array(dur * 4), loud: new Float32Array(dur * 4) });

test('random material: never a cut inside a word, never interleaved, with any length', () => {
  for (let seed = 1; seed <= 25; seed++) {
    let x = seed * 7919;
    const r = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    const items = Array.from({ length: 2 + (seed % 4) }, (_, k) => {
      const dur = 6 + r() * 70;
      const words = [];
      for (let t = r() * 3; t < dur - 1; ) { const e = Math.min(dur - 0.3, t + 0.5 + r() * 6); words.push([t, e]); t = e + 0.25 + r() * (r() < 0.2 ? 9 : 1.2); }
      const holes = Array.from({ length: 3 }, () => { const a = r() * dur; return [a, a + r() * 8, ['dark', 'blur', 'still'][Math.floor(r() * 3)]]; });
      return clip(`f${k}`, dur, { look: k + 1, date: T0 + Math.floor(r() * 9) * MIN, sound: say(dur, words), at: (t) => { const h = holes.find(([a, b]) => t >= a && t < b); return !h ? {} : h[2] === 'dark' ? { bad: 'dark' } : h[2] === 'blur' ? { blurry: true, sharp: 0.1 } : { motion: 0, peak: 0 }; } });
    });
    for (const target of [null, 15, 60]) coherent(film(items, { target }), items);
    const all = film(items, { all: true });
    coherent(all, items);
    assert.equal(all.segs.length, items.length);
  }
});

test('a wanted length is met fairly, with few cuts and no file lost', () => {
  const items = [clip('a', 90, { look: 1, sound: say(90) }), clip('b', 30, { look: 2, date: T0 + MIN, sound: say(30) }), clip('c', 40, { look: 3, date: T0 + 2 * MIN })];
  const m = film(items, { target: 60 });
  assert.ok(m.duration > 45 && m.duration < 66, `${m.duration}`);
  assert.deepEqual([...new Set(m.segs.map((s) => s.item))], ['a', 'b', 'c']);
  assert.ok(m.segs.length <= 8, `${m.segs.length} passages`);
  assert.ok(m.segs.every((s) => s.dur > 1.2));
  assert.ok(why(m, 'a').includes('length'));
  coherent(m, items);
  // A length that is already met changes nothing.
  assert.equal(film(items, { target: 300 }).duration, film(items).duration);
});

test('two takes: the better one stays; the same place with other words is only pointed out', () => {
  const s = say(12);
  const good = clip('good', 12, { look: 4, sound: s });
  const soft = clip('soft', 12, { look: 4, date: T0 + MIN, sound: s, at: () => ({ q: 0.4 }) });
  const m = film([soft, good]);
  assert.deepEqual(m.files.map((f) => [f.id, f.on, f.why, f.of]), [['good', true, null, null], ['soft', false, 'duplicate', 'good']]);
  const other = clip('other', 12, { look: 4, date: T0 + MIN, sound: say(12, [[1, 1.6], [4, 7.5], [8, 8.4], [10, 11.5]]) });
  assert.equal(likeness(good, other), 'alike');
  const n = film([good, other]);
  assert.ok(n.files.every((f) => f.on));
  assert.equal(n.files.filter((f) => f.like).length, 1);
});

test('restore a part, a file, everything; take a file out; order by hand', () => {
  const a = clip('a', 20, { sound: say(20, [[3, 8], [9, 15]]), at: (t) => (t < 2 ? { bad: 'dark' } : t > 17 ? { blurry: true, sharp: 0.1 } : {}) });
  const b = clip('b', 6, { look: 2, date: T0 + MIN, at: () => ({ bad: 'dark' }) });
  const base = film([a, b]);
  assert.equal(base.files[1].why, 'dark');
  const keys = base.files[0].parts.filter((p) => p.key).map((p) => p.key);
  assert.equal(keys.length, 2);
  const one = film([a, b], { back: [keys[0]] });
  assert.equal(one.segs.length, 1, 'a restored part joins its neighbour without a cut');
  assert.equal(one.segs[0].src, 0);
  assert.ok(one.duration > base.duration + 1.5);
  assert.deepEqual(why(one, 'a'), why(base, 'a'), 'restoring one part pushes nothing else out');
  assert.equal(film([a, b], { whole: { b: 'in' } }).segs.at(-1).item, 'b');
  assert.ok(Math.abs(film([a, b], { whole: { a: 'in' } }).duration - 20) < 0.05);
  assert.ok(Math.abs(film([a, b], { all: true }).duration - 26) < 0.1);
  assert.deepEqual(film([a, b], { all: true, whole: { a: 'out' } }).segs.map((s) => s.item), ['b']);
  assert.deepEqual(names(film([a, b], { order: ['b', 'a'] })), ['b', 'a']);
  const c = clip('c', 5, { look: 5, date: T0 + 30000 });
  assert.deepEqual(names(film([a, b, c], { order: ['b', 'a'] })), ['b', 'a', 'c'], 'a new file goes after the one it follows in time');
  const t = film([a], { target: 10 });
  const cut = t.files[0].parts.find((p) => p.why === 'length');
  assert.ok(film([a], { target: 10, back: [cut.key] }).duration > t.duration + 0.5);
});

test('a dissolve only where time jumps; only dark files: still a film', () => {
  const items = [clip('a', 6, { look: 1 }), clip('b', 6, { look: 2, date: T0 + 2 * MIN }), clip('c', 6, { look: 3, date: T0 + 300 * MIN })];
  assert.deepEqual(film(items).segs.map((s) => s.trans), ['cut', 'cut', 'fade']);
  assert.deepEqual(film(items, { plain: true }).segs.map((s) => s.trans), ['cut', 'cut', 'cut']);
  const m = film([clip('d', 6, { at: () => ({ bad: 'dark' }) })]);
  assert.ok(m.desperate && m.duration > 5.9);
});

test('shape and frame rate follow most of the material', () => {
  const items = [clip('a', 30, { w: 720, h: 1280, fps: 25 }), clip('b', 10, { look: 2, w: 1920, h: 1080, fps: 60 })];
  assert.deepEqual(naturalShape(items, film(items).files), { format: '9:16', fps: 25 });
  assert.equal(naturalShape([items[1]], film([items[1]]).files).fps, 30);
});

const RATE = 48000;
const tone = (f, sec, amp) => Float32Array.from({ length: sec * RATE }, (_, i) => Math.sin((2 * Math.PI * f * i) / RATE) * amp);

test('loudness follows BS.1770 and brings quiet and loud clips together', () => {
  const tr = new SoundTrace(6);
  const x = tone(997, 6, 10 ** (-20 / 20));
  tr.add({ left: x.subarray(0, 3 * RATE), right: x.subarray(0, 3 * RATE), rate: RATE }, 0);
  tr.add({ left: x.subarray(3 * RATE), right: x.subarray(3 * RATE), rate: RATE }, 3);
  // A stereo sine of 997 Hz peaking at -20 dBFS measures -20 LUFS.
  assert.ok(Math.abs(loudness(tr.power, [{ a: 0, b: 6 }]) + 20) < 0.2, `${loudness(tr.power, [{ a: 0, b: 6 }])}`);
  const gains = [0.25, 1].map((v) => { const s = say(10); s.power = s.power.map((p) => p * v * v); return loudnessGain(clip('a', 10, { sound: s })); });
  assert.ok(Math.abs(gains[0] / gains[1] - 4) < 0.05);
});

test('soundtrack in pieces: no seam between pieces, no hole at a join, music down under voices', () => {
  const left = tone(300, 12, 0.2);
  const c = (at, src, tail, fadeIn) => ({ left, right: left, rate: RATE, from: 0, at, src, dur: 5, gain: 1, fadeIn, fadeOut: 0.04, tail });
  const clips = [c(0, 1, 0.04, 0.01), c(5, 6, 0, 0.04)];
  const whole = mergeBlock({ t0: 0, n: 10 * RATE, rate: RATE, clips, duration: 10 });
  const parts = [0, 3, 6, 9].map((t0) => mergeBlock({ t0, n: Math.min(3, 10 - t0) * RATE, rate: RATE, clips, duration: 10 }).left);
  let k = 0;
  let worst = 0;
  for (const p of parts) for (const v of p) worst = Math.max(worst, Math.abs(v - whole.left[k++]));
  assert.ok(worst < 1e-5, `${worst}`);
  const level = (a, b) => Math.sqrt(whole.left.slice(a * RATE, b * RATE).reduce((n, v) => n + v * v, 0) / ((b - a) * RATE));
  for (let t = 4.8; t < 5.2; t += 0.01) assert.ok(level(t, t + 0.01) > 0.09, `hole at ${t}`);
  const music = { left: tone(200, 5, 0.3), right: tone(200, 5, 0.3), rate: RATE, gain: 0.5 };
  const m = mergeBlock({ t0: 0, n: 20 * RATE, rate: RATE, clips: [], music, talk: [{ a: 6, b: 9 }], duration: 20 }).left;
  const rms = (a, b) => Math.sqrt(m.slice(a * RATE, b * RATE).reduce((n, v) => n + v * v, 0) / ((b - a) * RATE));
  assert.ok(rms(7, 8) < 0.35 * rms(2, 3));
  for (let t = 10; t < 18; t += 0.1) assert.ok(rms(t, t + 0.1) > 0.05, `the loop has a hole at ${t}`);
  assert.equal(duckAt(20, [{ a: 6, b: 9 }]), 1);
});

test('a sound track shorter than its picture leaves no hole at the join', () => {
  const left = tone(300, 5, 0.2);
  left.fill(0, 4.96 * RATE);
  const next = tone(500, 5, 0.2);
  next.fill(0, 0, 0.03 * RATE);
  const o = { rate: RATE, from: 0, src: 0, dur: 5, gain: 1, fadeOut: 0.04 };
  const m = mergeBlock({ t0: 0, n: 10 * RATE, rate: RATE, duration: 10, clips: [{ ...o, left, right: left, at: 0, fadeIn: 0.01, tail: 0.04, first: 0, last: 4.96 * RATE }, { ...o, left: next, right: next, at: 5, fadeIn: 0.04, tail: 0, first: 0.03 * RATE, last: 5 * RATE }] }).left;
  for (let t = 4.9; t < 5.1; t += 0.01) { let e = 0; for (let i = 0; i < 480; i++) e += m[Math.round(t * RATE) + i] ** 2; assert.ok(Math.sqrt(e / 480) > 0.05, `hole at ${t.toFixed(2)}`); }
});

test('pauses are found between sentences', () => {
  const st = study(clip('a', 10, { sound: say(10, [[1, 3], [3.6, 6]]) }));
  assert.equal(st.voices.filter((v) => v.talk).length, 2);
});
