import test from 'node:test';
import assert from 'node:assert/strict';
import { mix, soundProfile } from '../../public/js/sound.js';
import { synth, TRACKS, arrangement } from '../../public/js/music.js';
import { rng } from '../../public/js/util.js';

const RATE = 48000;
const tone = (f, sec, amp, rate = RATE) => Float32Array.from({ length: sec * rate }, (_, i) => Math.sin((2 * Math.PI * f * i) / rate) * amp);
const rms = (x, a, b) => { let e = 0; for (let i = a * RATE | 0; i < (b * RATE | 0); i++) e += x[i] ** 2; return Math.sqrt(e / ((b - a) * RATE)); };

/** Syllables: a buzzing voice and hissing consonants, 4 a second, with pauses. */
function voice(sec, rate = 16000) {
  const r = rng(3);
  const x = new Float32Array(sec * rate);
  for (let i = 0; i < x.length; i++) {
    const t = i / rate;
    const syl = t * 4;
    const p = syl % 1;
    if (Math.floor(syl) % 6 === 5) continue;
    const e = Math.sin(Math.PI * Math.min(1, p * 1.15)) ** 1.5;
    const f0 = 130 + 25 * Math.sin(t * 3);
    x[i] = p < 0.22 ? (r() - 0.5) * 0.12 : e * 0.3 * (Math.sin(2 * Math.PI * f0 * t) + 0.6 * Math.sin(2 * Math.PI * f0 * 4 * t) + 0.3 * Math.sin(2 * Math.PI * f0 * 9 * t));
  }
  return x;
}

test('speech is told from tones, noise and silence', () => {
  const avg = (x) => { const s = soundProfile(x, 16000).speech; return s.reduce((a, b) => a + b, 0) / s.length; };
  const r = rng(9);
  assert.ok(avg(voice(8)) > 0.45, `voice ${avg(voice(8))}`);
  assert.ok(avg(tone(440, 8, 0.3, 16000)) < 0.1);
  assert.ok(avg(Float32Array.from({ length: 128000 }, () => (r() - 0.5) * 0.4)) < 0.1);
  assert.equal(avg(new Float32Array(128000)), 0);
});

test('mix: balance, ducking under speech, no clipping, silence at the end', () => {
  const music = { left: tone(220, 10, 0.3), right: tone(220, 10, 0.3), rate: RATE, loops: [{ film: 0, song: 0, len: 10 }] };
  const clip = { left: tone(1000, 3, 0.2, 44100), right: tone(1000, 3, 0.2, 44100), rate: 44100, at: 3, dur: 3, speech: true };
  const m = mix({ duration: 9, rate: RATE, music, clips: [clip], balance: 0.5 });
  assert.equal(m.left.length, 9 * RATE);
  assert.ok(Math.max(...m.left.filter((_, i) => i % 7 === 0).map(Math.abs)) <= 0.985);
  assert.ok(Math.abs(m.left.at(-1)) < 0.001);
  const only = mix({ duration: 9, rate: RATE, music, clips: [{ ...clip, left: new Float32Array(3 * 44100), right: new Float32Array(3 * 44100) }], balance: 0.5 });
  assert.ok(rms(only.left, 4, 5) < 0.45 * rms(only.left, 1, 2), 'ducked');
  const solo = mix({ duration: 9, rate: RATE, music, clips: [clip], balance: 1 });
  assert.ok(Math.abs(rms(solo.left, 4, 5) - rms(solo.left, 1, 2)) < 0.01, 'music only: no ducking, no clip');
  const orig = mix({ duration: 9, rate: RATE, music, clips: [clip], balance: 0 });
  assert.ok(rms(orig.left, 1, 2) < 1e-6 && rms(orig.left, 4, 5) > 0.05);
});

test('a looping song has no holes', () => {
  const music = { left: tone(220, 4, 0.3), right: tone(220, 4, 0.3), rate: RATE, loops: [0, 1, 2].map((k) => ({ film: k * 3, song: 0.5, len: 3 })) };
  const m = mix({ duration: 9, rate: RATE, music, clips: [], balance: 1 });
  for (let t = 0.1; t < 7.5; t += 0.05) assert.ok(rms(m.left, t, t + 0.05) > 0.1, `hole at ${t}`);
});

test('built-in tracks: length, level, structure', () => {
  assert.equal(arrangement(16).at(-1), 3);
  assert.equal(arrangement(16)[0], 0);
  for (const id of Object.keys(TRACKS)) {
    const t0 = performance.now();
    const s = synth(id, 64);
    const ms = performance.now() - t0;
    assert.ok(s.left.length / RATE >= 64 * s.period);
    assert.ok(s.left.every(Number.isFinite) && s.right.every(Number.isFinite), id);
    const full = 40 * s.period;
    assert.ok(rms(s.left, full, full + 4) > 0.06, `${id} too quiet: ${rms(s.left, full, full + 4)}`);
    assert.ok(rms(s.left, full, full + 4) > rms(s.left, 0.2, 2.2), `${id} grows`);
    assert.equal(s.energy.length, 64);
    assert.ok(ms < 8000, `${id} ${ms}ms`);
  }
});
