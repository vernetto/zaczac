import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBeats, bestStart, songGrid } from '../../public/js/beat.js';
import { synth, TRACKS } from '../../public/js/music.js';
import { rng } from '../../public/js/util.js';

const SR = 22050;

/** Clicks on every beat (louder and lower on the first of each bar) over noise. */
function clicks(bpm, seconds, { offset = 0, noise = 0.02, jitter = 0 } = {}) {
  const r = rng(5);
  const x = new Float32Array(seconds * SR);
  for (let i = 0; i < x.length; i++) x[i] = (r() * 2 - 1) * noise;
  const times = [];
  for (let k = 0, t = offset; t < seconds - 0.1; k++, t = offset + (k * 60) / bpm) {
    const at = t + (r() - 0.5) * jitter;
    times.push(at);
    const f = k % 4 === 0 ? 70 : 900;
    for (let i = 0; i < 0.06 * SR; i++) {
      x[Math.floor(at * SR) + i] += Math.sin((2 * Math.PI * f * i) / SR) * Math.exp(-i / (0.02 * SR)) * 0.8;
    }
  }
  return { x, times };
}

const hits = (beats, times, tol) => times.filter((t) => beats.some((b) => Math.abs(b - t) < tol)).length / times.length;

for (const bpm of [72, 90, 104, 120, 128, 145]) {
  test(`clicks at ${bpm} bpm: tempo and beat positions`, () => {
    const { x, times } = clicks(bpm, 24, { offset: 0.37 });
    const a = analyzeBeats([x], SR);
    const ratio = a.bpm / bpm;
    assert.ok([0.5, 1, 2].some((k) => Math.abs(ratio / k - 1) < 0.02), `bpm ${a.bpm}`);
    assert.ok(Math.abs(ratio - 1) < 0.02, `octave: ${a.bpm}`);
    assert.ok(hits(a.beats, times, 0.035) > 0.93, `hits ${hits(a.beats, times, 0.035)}`);
    const first = a.beats[a.downbeat];
    const bar = (60 / bpm) * 4;
    const off = (((first - 0.37) % bar) + bar) % bar;
    assert.ok(Math.min(off, bar - off) < 0.06, `downbeat off by ${off}`);
  });
}

test('a human drummer (jitter) and strong noise are still followed', () => {
  const { x, times } = clicks(110, 30, { noise: 0.12, jitter: 0.03 });
  const a = analyzeBeats([x], SR);
  assert.ok(Math.abs(a.bpm / 110 - 1) < 0.03, `bpm ${a.bpm}`);
  assert.ok(hits(a.beats, times, 0.05) > 0.85);
});

for (const id of Object.keys(TRACKS)) {
  test(`real music: beats of the built-in track "${id}" are found`, () => {
    const s = synth(id, 48);
    const a = analyzeBeats([s.left, s.right], 48000);
    const bpm = TRACKS[id].bpm;
    const k = [0.5, 1, 2].find((m) => Math.abs(a.bpm / bpm / m - 1) < 0.025);
    assert.ok(k, `${a.bpm} vs ${bpm}`);
    // On a strongly swung lo-fi groove the tracker may settle on the off-beats: only the tempo is guaranteed.
    if (TRACKS[id].swing) return;
    // Leave out the intro, which has no drums. Half-time or double-time readings are musically fine.
    const times = Array.from({ length: 32 }, (_, i) => (12 + i) * s.period).filter((_, i) => k >= 1 || i % 2 === 0);
    const other = times.map((t) => t + s.period);
    assert.ok(Math.max(hits(a.beats, times, 0.06), k < 1 ? hits(a.beats, other, 0.06) : 0) > 0.8, 'positions');
  });
}

test('no pulse: falls back to a steady grid with zero confidence', () => {
  const x = new Float32Array(10 * SR);
  const a = analyzeBeats([x], SR);
  assert.equal(a.confidence, 0);
  assert.ok(a.beats.length > 15);
});

test('the song grid is monotonic, starts on a bar and loops when the song is short', () => {
  const { x } = clicks(120, 12);
  const a = analyzeBeats([x], SR);
  const start = bestStart(a, 30);
  assert.equal((start - a.downbeat) % 4, 0);
  const g = songGrid(a, start, 30);
  assert.equal(g.times[0], 0);
  assert.ok(g.times.at(-1) > 30);
  assert.ok(g.loops.length >= 3);
  for (let i = 1; i < g.times.length; i++) assert.ok(g.times[i] - g.times[i - 1] > 0.35 && g.times[i] - g.times[i - 1] < 0.7);
});
