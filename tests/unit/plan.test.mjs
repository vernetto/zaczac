import test from 'node:test';
import assert from 'node:assert/strict';
import { frameMetrics, marks, isBlurry, isDark, sigDistance } from '../../public/js/metrics.js';
import { makePlan, layout, alternatives, triage, STYLES } from '../../public/js/plan.js';
import { steadyGrid } from '../../public/js/beat.js';
import { rng } from '../../public/js/util.js';

const W = 160;
const H = 90;

/** A picture made of random rectangles; blur and gain simulate bad shots. */
function picture(seed, { blur = 0, gain = 1, shift = 0 } = {}) {
  const r = rng(seed);
  let px = new Float32Array(W * H * 3);
  const base = [r() * 160 + 40, r() * 160 + 40, r() * 160 + 40];
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) px[i * 3 + c] = base[c];
  for (let k = 0; k < 40; k++) {
    const x0 = (r() * W + shift) | 0;
    const y0 = (r() * H) | 0;
    const w = (4 + r() * 40) | 0;
    const h = (4 + r() * 30) | 0;
    const col = [r() * 255, r() * 255, r() * 255];
    for (let y = y0; y < Math.min(H, y0 + h); y++) for (let x = x0; x < Math.min(W, x0 + w); x++) for (let c = 0; c < 3; c++) px[(y * W + x) * 3 + c] = col[c];
  }
  for (let p = 0; p < blur; p++) {
    const q = new Float32Array(px.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx;
        const Y = y + dy;
        if (X >= 0 && Y >= 0 && X < W && Y < H) { s += px[(Y * W + X) * 3 + c]; n++; }
      }
      q[(y * W + x) * 3 + c] = s / n;
    }
    px = q;
  }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { for (let c = 0; c < 3; c++) out[i * 4 + c] = px[i * 3 + c] * gain; out[i * 4 + 3] = 255; }
  return out;
}

function sample(t, seed, opt = {}) {
  const m = frameMetrics(picture(seed, opt), W, H);
  m.motion = opt.motion ?? 0.03;
  const k = marks(m);
  return { t, m, q: k.quality, blurry: isBlurry(m), bad: isDark(m) ? 'dark' : null, speech: opt.speech || 0, cut: !!opt.cut };
}

const photo = (id, seed, opt) => ({ id, kind: 'photo', dur: 0, date: seed, samples: [sample(0, seed, opt)] });
function video(id, seed, dur, opt = () => ({})) {
  const samples = [];
  for (let t = 0; t < dur; t += 0.25) samples.push(sample(t, seed, { shift: t * 6, ...opt(t) }));
  return { id, kind: 'video', dur, date: seed, samples };
}

test('metrics: blur, darkness and similarity', () => {
  for (let s = 1; s < 12; s++) {
    const ok = frameMetrics(picture(s), W, H);
    const blurred = frameMetrics(picture(s, { blur: 14 }), W, H);
    assert.ok(!isBlurry(ok), `sharp ${s}: ${ok.sharp}`);
    assert.ok(isBlurry(blurred), `blurred ${s}: ${blurred.sharp}`);
    assert.ok(isDark(frameMetrics(picture(s, { gain: 0.09 }), W, H)));
    assert.ok(marks(ok).quality > marks(blurred).quality);
    assert.ok(sigDistance(ok.sig, frameMetrics(picture(s, { gain: 0.93, shift: 1 }), W, H).sig) < 0.2);
    assert.ok(sigDistance(ok.sig, frameMetrics(picture(s + 50), W, H).sig) > 0.35);
  }
});

const items = [
  video('v1', 1, 12), video('v2', 2, 6), video('v3', 3, 20),
  photo('p1', 4), photo('p2', 5), photo('p3', 6), photo('p4', 7),
  photo('blurred', 8, { blur: 16 }), photo('night', 9, { gain: 0.06 }), { ...photo('copy', 4, { gain: 0.95 }), date: 99 },
];

test('triage drops blurry, dark and duplicate shots and says why', () => {
  const { kept, rejected } = triage(items);
  assert.deepEqual(Object.fromEntries(rejected.map((r) => [r.id === 'p1' ? 'copy' : r.id, r.why])), { blurred: 'blurry', night: 'dark', copy: 'duplicate' });
  assert.equal(kept.length, 7);
});

for (const style of Object.keys(STYLES)) for (const target of [15, 30, 60]) {
  test(`plan ${style} ${target}s: on the beat, right length, everything used`, () => {
    const grid = steadyGrid(60 / 118, target + 4);
    const plan = makePlan({ items, grid, target, style });
    const beats = new Set(grid.times.map((t) => t.toFixed(4)));
    let end = 0;
    for (const s of plan.segs) {
      assert.ok(Math.abs(s.start - end) < 1e-6, 'no gaps');
      assert.ok(beats.has(s.start.toFixed(4)), 'cut on a beat');
      assert.ok(s.dur > 0.3);
      end = s.start + s.dur;
      const it = items.find((i) => i.id === s.item);
      if (it.kind === 'video') assert.ok(s.src >= 0 && s.src + s.dur * s.speed <= it.dur + 1e-6, 'inside the clip');
    }
    assert.ok(Math.abs(plan.duration - end) < 1e-6);
    if (!plan.short) assert.ok(Math.abs(plan.duration - target) <= 2 * grid.period + 1e-6, `length ${plan.duration}`);
    const used = new Set(plan.segs.map((s) => s.item));
    for (const bad of ['blurred', 'night']) assert.ok(!used.has(bad));
    if (plan.segs.length >= 7) assert.equal(used.size, 7, 'every good item appears');
    // Moments of the same clip do not repeat.
    for (const a of plan.segs) for (const b of plan.segs) if (a !== b && a.item === b.item && a.kind === 'video') {
      assert.ok(Math.min(a.src + a.dur, b.src + b.dur) - Math.max(a.src, b.src) < 0.3, `repeat ${a.item} ${a.src} ${b.src}`);
    }
  });
}

test('same seed = same film, other seed = another version', () => {
  const grid = steadyGrid(0.5, 34);
  const key = (p) => JSON.stringify(p.segs.map((s) => [s.item, s.src.toFixed(2), s.beats, s.trans]));
  const mk = (seed) => key(makePlan({ items, grid, target: 30, style: 'travel', seed }));
  assert.equal(mk(1), mk(1));
  assert.equal(new Set([1, 2, 3, 4, 5].map(mk)).size, 5);
});

test('the good part of a clip is chosen, and scene changes are not crossed', () => {
  const v = video('v', 21, 16, (t) => (t < 6 || t > 11 ? { blur: 12 } : {}));
  const plan = makePlan({ items: [v, photo('p', 30)], grid: steadyGrid(0.5, 12), target: 6, style: 'memories' });
  const s = plan.segs.find((x) => x.item === 'v');
  assert.ok(s.src >= 5.5 && s.src + s.dur <= 11.6, `${s.src}+${s.dur}`);
  const c = video('c', 22, 10, (t) => ({ cut: t === 5 }));
  const p2 = makePlan({ items: [c], grid: steadyGrid(0.5, 14), target: 8, style: 'travel' });
  for (const x of p2.segs) assert.ok(!(x.src < 4.9 && x.src + x.dur > 5.1), `crosses: ${x.src}+${x.dur}`);
});

test('blurry stretches do not count as material: shorter film, sharp moments only', () => {
  const v = video('v', 24, 20, (t) => (t < 8 || t > 14 ? { blur: 12 } : {}));
  const plan = makePlan({ items: [v], grid: steadyGrid(0.5, 40), target: 30, style: 'travel' });
  assert.ok(plan.short && plan.duration <= 8);
  for (const s of plan.segs) assert.ok(s.src > 7 && s.src + s.dur < 15, `${s.src}+${s.dur}`);
});

test('a long film never falls back on burnt or blurry stretches', () => {
  const bad = (t) => t > 26 || (t > 8 && t < 11);
  const v = video('v', 25, 35, (t) => (bad(t) ? { blur: 12, shift: t } : { shift: t }));
  const w = video('w', 26, 17, (t) => ({ shift: t }));
  for (const style of ['party', 'travel']) for (let seed = 1; seed < 6; seed++) {
    const plan = makePlan({ items: [v, w], grid: steadyGrid(60 / 124, 70), target: 60, style, seed });
    assert.ok(plan.duration > 25 && Math.max(...plan.segs.map((s) => s.dur)) < 5, `${plan.duration}: ${plan.segs.map((s) => s.dur.toFixed(1))}`);
    let spoiled = 0;
    for (const s of plan.segs) if (s.item === 'v') for (let t = s.src; t < s.src + s.dur; t += 0.1) if (bad(t)) spoiled += 0.1;
    assert.ok(spoiled < 1, `${style} ${seed}: ${spoiled.toFixed(1)} s of bad film; ${plan.segs.filter((s) => s.item === 'v').map((s) => `${s.src.toFixed(1)}+${s.dur.toFixed(1)}`)}; bad: ${v.samples.filter((s) => s.blurry).map((s) => s.t)}`);
  }
});

test('story style prefers the part where somebody talks', () => {
  const v = video('v', 23, 20, (t) => ({ speech: t >= 12 && t < 18 ? 1 : 0 }));
  const plan = makePlan({ items: [v], grid: steadyGrid(0.5, 10), target: 4, style: 'story' });
  assert.ok(plan.segs.some((s) => s.speech), JSON.stringify(plan.segs.map((s) => [s.src, s.dur])));
});

test('little material: a shorter film instead of repeats; only bad material: still a film', () => {
  const grid = steadyGrid(0.5, 64);
  const p = makePlan({ items: [photo('a', 1), photo('b', 2)], grid, target: 60, style: 'party' });
  assert.ok(p.short && p.duration < 8 && p.segs.length === 2);
  const bad = makePlan({ items: [photo('n', 9, { gain: 0.05 })], grid, target: 15, style: 'party' });
  assert.ok(bad.desperate && bad.segs.length === 1);
  assert.equal(makePlan({ items: [], grid, target: 15, style: 'party' }).segs.length, 0);
});

test('manual edits keep the beat', () => {
  const grid = steadyGrid(0.5, 40);
  const plan = makePlan({ items, grid, target: 15, style: 'travel' });
  plan.segs[1].beats += 1;
  plan.segs.splice(3, 1);
  [plan.segs[0], plan.segs[2]] = [plan.segs[2], plan.segs[0]];
  const p = layout(plan, grid, items);
  assert.equal(p.segs[0].tdur, 0);
  for (const s of p.segs) assert.ok(Math.abs(s.start / 0.5 - Math.round(s.start / 0.5)) < 1e-9);
  const alt = alternatives(p, 0, items);
  assert.ok(alt.length > 3);
  assert.ok(alt.every((a) => a.item !== p.segs[0].item || a.src !== p.segs[0].src));
});
