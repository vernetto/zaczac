// What a frame looks like: sharpness, exposure, colour, motion, where the subject is.
// Pure functions on RGBA pixels.
import { clamp } from './util.js';

export const SIG = 8;

/**
 * @param {Uint8ClampedArray} px RGBA pixels
 * @param {Float32Array|null} prev luma of the previous sample (same size), for motion
 */
export function frameMetrics(px, w, h, prev = null) {
  const n = w * h;
  const Y = new Float32Array(n);
  let sum = 0;
  let dark = 0;
  let bright = 0;
  let sat = 0;
  const sig = new Float32Array(SIG * SIG);
  const chroma = new Float32Array(16 * 2);
  const cells = new Float32Array(SIG * SIG);
  const ccells = new Float32Array(16);
  const skin = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(SIG - 1, ((y * SIG) / h) | 0);
    const cy = Math.min(3, ((y * 4) / h) | 0);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = px[i * 4];
      const g = px[i * 4 + 1];
      const b = px[i * 4 + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      Y[i] = l;
      sum += l;
      if (l < 28) dark++;
      if (l > 245) bright++;
      const mx = Math.max(r, g, b);
      sat += mx ? (mx - Math.min(r, g, b)) / mx : 0;
      const cb = 0.564 * (b - l);
      const cr = 0.713 * (r - l);
      // Skin of any tone falls in a narrow chroma range: only a hint about where people are.
      if (cr > 7 && cr < 45 && cb < -3 && cb > -45 && l > 35) skin[i] = 1;
      const s = sy * SIG + Math.min(SIG - 1, ((x * SIG) / w) | 0);
      sig[s] += l;
      cells[s]++;
      const c = cy * 4 + Math.min(3, ((x * 4) / w) | 0);
      chroma[c * 2] += cb;
      chroma[c * 2 + 1] += cr;
      ccells[c]++;
    }
  }
  const luma = sum / n;
  let varY = 0;
  for (let i = 0; i < n; i++) varY += (Y[i] - luma) ** 2;
  for (let i = 0; i < sig.length; i++) sig[i] /= cells[i] || 1;
  for (let i = 0; i < 16; i++) { chroma[i * 2] /= ccells[i] || 1; chroma[i * 2 + 1] /= ccells[i] || 1; }

  // Sharpness: in a sharp picture neighbouring pixels change abruptly where there is detail. The
  // measure compares fine changes (1 px) with coarser ones (4 px), so it does not depend on
  // contrast, and keeps the best tiles, because a blurred background is not a fault. Horizontal and
  // vertical detail are kept apart, and the worse one counts: camera shake smears only one way.
  const TX = 5;
  const TY = 5;
  const fine = new Float32Array(TX * TY * 2);
  const coarse = new Float32Array(TX * TY * 2);
  const moved = new Float32Array(TX * TY);
  let fx = 0;
  let fy = 0;
  let fw = 0;
  let motion = 0;
  for (let y = 4; y < h - 4; y++) {
    const ty = Math.min(TY - 1, ((y * TY) / h) | 0);
    for (let x = 4; x < w - 4; x++) {
      const i = y * w + x;
      const t = ty * TX + Math.min(TX - 1, ((x * TX) / w) | 0);
      const h1 = 2 * Y[i] - Y[i - 1] - Y[i + 1];
      const v1 = 2 * Y[i] - Y[i - w] - Y[i + w];
      const h4 = 2 * Y[i] - Y[i - 4] - Y[i + 4];
      const v4 = 2 * Y[i] - Y[i - 4 * w] - Y[i + 4 * w];
      const l1 = h1 + v1;
      fine[t * 2] += h1 * h1;
      fine[t * 2 + 1] += v1 * v1;
      coarse[t * 2] += h4 * h4;
      coarse[t * 2 + 1] += v4 * v4;
      let m = 0;
      if (prev) { m = Math.abs(Y[i] - prev[i]); motion += m; moved[t] += m; }
      const dx = x / w - 0.5;
      const dy = y / h - 0.5;
      const wgt = (Math.min(60, Math.abs(l1)) + Math.min(40, m) * 1.2 + (skin[i] ? 22 : 0)) * (1.15 - 1.2 * (dx * dx + dy * dy));
      fx += wgt * x;
      fy += wgt * y;
      fw += wgt;
    }
  }
  const tiles = [];
  for (let t = 0; t < TX * TY; t++) {
    const area = (w / TX) * (h / TY);
    // Flat tiles (sky, walls) say nothing about focus.
    const r = [0, 1].map((k) => (coarse[t * 2 + k] / area > 25 ? Math.sqrt(fine[t * 2 + k] / coarse[t * 2 + k]) : null)).filter((x) => x !== null);
    if (r.length) tiles.push(Math.min(...r));
  }
  tiles.sort((a, b) => b - a);
  const sharp = tiles.length ? tiles[Math.min(tiles.length - 1, Math.floor(tiles.length * 0.2))] : 0;

  return {
    luma: luma / 255,
    contrast: Math.sqrt(varY / n) / 255,
    dark: dark / n,
    bright: bright / n,
    sat: sat / n,
    sharp,
    flat: tiles.length === 0,
    motion: prev ? motion / ((w - 8) * (h - 8) * 255) : 0,
    // The liveliest tile: a small figure crossing a still landscape is not "nothing happens".
    peak: prev ? Math.max(...moved) / ((w / TX) * (h / TY) * 255) : 0,
    fx: fw ? clamp(fx / fw / w, 0, 1) : 0.5,
    fy: fw ? clamp(fy / fw / h, 0, 1) : 0.5,
    sig: { y: sig, c: chroma },
    Y,
  };
}

/** Distance between two pictures: 0 = identical, about 1 = unrelated. */
export function sigDistance(a, b) {
  const stat = (v) => {
    let m = 0;
    for (const x of v) m += x;
    m /= v.length;
    let s = 0;
    for (const x of v) s += (x - m) ** 2;
    return [m, Math.max(8, Math.sqrt(s / v.length))];
  };
  const [ma, sa] = stat(a.y);
  const [mb, sb] = stat(b.y);
  let d = 0;
  for (let i = 0; i < a.y.length; i++) d += Math.abs((a.y[i] - ma) / sa - (b.y[i] - mb) / sb);
  d /= a.y.length;
  let c = 0;
  for (let i = 0; i < a.c.length; i++) c += Math.abs(a.c[i] - b.c[i]);
  c /= a.c.length;
  return d * 0.75 + c / 40 + Math.abs(ma - mb) / 400;
}

/** 0-1 marks for one frame, from its metrics. */
export function marks(m) {
  const sharp = m.flat ? 0.3 : clamp((m.sharp - 0.2) / 0.26, 0, 1);
  const expo = clamp((m.luma - 0.08) / 0.17, 0, 1) * clamp((1.0 - m.luma) / 0.2, 0, 1)
    * clamp(1.35 - m.dark * 1.2, 0, 1) * clamp(1.3 - m.bright * 1.5, 0, 1);
  const contrast = clamp(m.contrast / 0.2, 0, 1);
  const colour = clamp(m.sat / 0.45, 0, 1);
  return { sharp, expo, quality: 0.42 * sharp + 0.3 * expo + 0.16 * contrast + 0.12 * colour };
}

export const isBlurry = (m) => !m.flat && m.sharp < 0.25;
export const isDark = (m) => m.luma < 0.09 || (m.luma < 0.13 && m.dark > 0.75);
export const isBurnt = (m) => m.luma > 0.93 || m.bright > 0.7;
/** Lens covered, pocket, plain wall. */
export const isEmpty = (m) => m.contrast < 0.025;
