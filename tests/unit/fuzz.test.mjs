import test from 'node:test';
import assert from 'node:assert/strict';
import { makePlan, STYLES } from '../../public/js/plan.js';
import { steadyGrid } from '../../public/js/beat.js';
import { rng } from '../../public/js/util.js';

test('any mix of material gives a valid film', () => {
  const r = rng(42);
  for (let n = 0; n < 1500; n++) {
    const items = Array.from({ length: 1 + Math.floor(r() * 14) }, (_, k) => {
      const kind = r() < 0.4 ? 'photo' : 'video';
      const dur = kind === 'photo' ? 0 : 0.3 + r() ** 3 * 90;
      const samples = [];
      let bad = false;
      for (let t = 0; t < Math.max(0.1, dur); t += 0.25) {
        if (r() < 0.1) bad = !bad;
        const sig = { y: Float32Array.from({ length: 64 }, () => r() * 255), c: Float32Array.from({ length: 32 }, () => r() * 40 - 20) };
        samples.push({ t, q: r(), blurry: bad, bad: null, cut: r() < 0.02, speech: r(), loud: 0, m: { motion: r() * 0.2, fx: r(), fy: r(), luma: r(), sig } });
      }
      return { id: `i${k}`, kind, dur, date: k, samples };
    });
    const style = Object.keys(STYLES)[n % 5];
    const target = [15, 30, 60][n % 3];
    const grid = steadyGrid(60 / (70 + r() * 90), target + 30);
    const p = makePlan({ items, grid, target, style, seed: 1 + (n % 7) });
    assert.ok(p.segs.length > 0 && p.duration > 0.5 && p.duration < target + 4 * grid.period, `${p.duration}`);
    if (p.duration > 12) assert.ok(Math.max(...p.segs.map((s) => s.dur)) < 10, `endless moment: ${Math.max(...p.segs.map((s) => s.dur))}`);
    for (const s of p.segs) {
      const it = items.find((i) => i.id === s.item);
      assert.ok(Number.isFinite(s.src) && Number.isFinite(s.fx) && s.dur > 0.2, 'numbers');
      if (it.kind === 'video') assert.ok(s.src >= 0 && s.src <= it.dur, 'inside the clip');
    }
  }
});
