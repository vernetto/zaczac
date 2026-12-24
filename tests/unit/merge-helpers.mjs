// Invented clips for the merge tests: metrics and sound envelopes, without real files.
export { makeMerge, newChoices, storyOrder, nameDate, useless, isSafeCut, study, naturalShape, likeness } from '../../public/js/merge.js';
import { gainOf } from '../../public/js/merge.js';

export const T0 = Date.UTC(2026, 7, 1, 10);
export const MIN = 60000;
export const loudnessGain = (item) => gainOf(item, [{ a: 0, b: item.dur }]);

const picture = (look) => ({
  y: Float32Array.from({ length: 64 }, (_, i) => 120 + 70 * Math.sin(i * look * 1.7 + look * look)),
  c: Float32Array.from({ length: 32 }, (_, i) => 20 * Math.sin(i * look * 0.9 + look)),
});

/** Sound of somebody who talks during `words` ([[from, to]]); by default 2.4 s sentences and 0.6 s pauses. */
export function say(dur, words) {
  words ??= Array.from({ length: Math.floor(dur / 3) }, (_, k) => [k * 3 + 0.3, k * 3 + 2.7]);
  const level = new Float32Array(Math.ceil(dur * 50));
  for (let f = 0; f < level.length; f++) level[f] = words.some(([a, b]) => f * 0.02 >= a && f * 0.02 < b) ? 0.08 + 0.05 * Math.sin(f * 0.9) : 0.002;
  const speech = new Float32Array(Math.ceil(dur * 4)).map((_, s) => (words.some(([a, b]) => s / 4 >= a - 0.5 && s / 4 < b + 0.5) ? 0.8 : 0));
  return { level, power: level.map((l) => 2 * l * l), speech, loud: speech };
}

/** `at(t)` changes single samples: {bad, blurry, sharp, motion, peak, q}. */
export function clip(id, dur, { look = 1, at = () => ({}), sound = null, date = T0, dateFrom = 'inside', name = `${id}.mp4`, chosen, w = 1920, h = 1080, fps = 30 } = {}) {
  const scan = [];
  for (let t = 0; t < dur - 0.03; t += 0.25) {
    const o = at(t);
    scan.push({ t, q: o.q ?? 0.8, blurry: !!o.blurry, bad: o.bad ?? null, cut: false, near: t > 0, speech: 0, loud: 0, m: { sharp: o.sharp ?? 0.5, motion: o.motion ?? 0.03, peak: o.peak ?? 0.08, luma: 0.5, fx: 0.5, fy: 0.5, sig: picture(look) } });
  }
  return { id, kind: 'video', dur, w, h, fps, date, dateFrom, name, chosen, scan, samples: scan, sound };
}

export function photo(id, o = {}) {
  const p = clip(id, 0.2, { name: `${id}.jpg`, ...o });
  return { ...p, kind: 'photo', dur: 0 };
}
