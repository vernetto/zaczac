// Small helpers shared by the pure modules and the UI.

export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a, b, p) => a + (b - a) * p;
export const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);
export const easeOut = (p) => 1 - (1 - p) ** 3;
export const smooth = (p) => p * p * (3 - 2 * p);

/** Deterministic random generator (mulberry32): the same seed gives the same montage. */
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function median(list) {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

export class Cancelled extends Error {
  constructor() { super('cancelled'); this.name = 'Cancelled'; }
}
