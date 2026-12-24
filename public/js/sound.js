// Sound of the clips: loudness and speech, and the final mix. Pure functions on Float32Array.
import { clamp } from './util.js';

export const STEP = 0.25;

/**
 * Loudness and "is somebody talking" for every quarter of a second.
 * Speech is recognised by its rhythm: syllables and pauses change the level a few times a second,
 * and voiced/unvoiced sounds make the zero-crossing rate jump.
 */
export function soundProfile(mono, sampleRate) {
  const fr = Math.round(sampleRate * 0.02);
  const n = Math.floor(mono.length / fr);
  const rms = new Float32Array(n);
  const zcr = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    let z = 0;
    for (let i = f * fr; i < (f + 1) * fr; i++) {
      e += mono[i] * mono[i];
      if (i && (mono[i] >= 0) !== (mono[i - 1] >= 0)) z++;
    }
    rms[f] = Math.sqrt(e / fr);
    zcr[f] = z / 0.02;
  }
  const per = STEP / 0.02;
  const steps = Math.floor(n / per);
  const loud = new Float32Array(steps);
  const speech = new Float32Array(steps);
  for (let s = 0; s < steps; s++) {
    const a = Math.floor(s * per);
    let e = 0;
    for (let f = a; f < a + per && f < n; f++) e += rms[f] ** 2;
    loud[s] = Math.sqrt(e / per);
    // One and a half seconds around the step.
    const lo = Math.max(0, a - 30);
    const hi = Math.min(n, a + 43);
    let m = 0;
    let zm = 0;
    for (let f = lo; f < hi; f++) { m += rms[f]; zm += zcr[f]; }
    const c = hi - lo;
    m /= c;
    zm /= c;
    if (m < 0.008) continue;
    let v = 0;
    let zv = 0;
    let crossings = 0;
    let quiet = 0;
    for (let f = lo; f < hi; f++) {
      v += (rms[f] - m) ** 2;
      zv += (zcr[f] - zm) ** 2;
      if (f > lo && (rms[f] > m) !== (rms[f - 1] > m)) crossings++;
      if (rms[f] < m * 0.35) quiet++;
    }
    const depth = Math.sqrt(v / c) / m;
    const rate = crossings / 2 / (c * 0.02);
    const zvar = Math.sqrt(zv / c) / (zm + 1);
    const score = clamp((depth - 0.3) / 0.4, 0, 1) * clamp((9 - rate) / 3, 0, 1) * clamp((rate - 0.8) / 1.2, 0, 1)
      * clamp((zvar - 0.12) / 0.25, 0, 1) * (zm > 250 && zm < 5500 ? 1 : 0.2) * clamp(quiet / c / 0.08, 0.3, 1);
    speech[s] = Math.sqrt(score);
  }
  return { loud, speech };
}

/** Read `channels` at `pos` (in samples, fractional) with cubic interpolation. */
function hermite(x, pos) {
  const i = Math.floor(pos);
  const f = pos - i;
  const a = x[i - 1] ?? x[i] ?? 0;
  const b = x[i] ?? 0;
  const c = x[i + 1] ?? 0;
  const d = x[i + 2] ?? c;
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

/**
 * Final stereo mix.
 * @param {object} o
 * @param {number} o.duration film length in seconds
 * @param {number} o.rate output sample rate
 * @param {{left,right,rate,loops,gain?}|null} o.music
 * @param {{left,right,rate,at,dur,speech}[]} o.clips original sound of each moment
 * @param {number} o.balance 0 = only original sound, 1 = only music
 */
export function mix({ duration, rate, music, clips, balance }) {
  const n = Math.round(duration * rate);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const clipGain = music ? clamp((1 - balance) * 2, 0, 1) : 1;
  const musicGain = music ? clamp(balance * 2, 0, 1) : 0;

  // Where somebody speaks and the original sound is audible, the music steps back.
  const duck = new Float32Array(n).fill(1);
  if (clipGain > 0.02) for (const c of clips) {
    if (!c.speech || !c.left) continue;
    const a = Math.round(c.at * rate);
    const b = Math.round((c.at + c.dur) * rate);
    const ramp = Math.round(0.25 * rate);
    const low = 1 - 0.68 * clipGain;
    for (let i = Math.max(0, a - ramp); i < Math.min(n, b + ramp); i++) {
      const g = i < a ? 1 - ((i - a + ramp) / ramp) * (1 - low) : i > b ? low + ((i - b) / ramp) * (1 - low) : low;
      if (g < duck[i]) duck[i] = g;
    }
  }

  if (music && musicGain > 0) {
    const ratio = music.rate / rate;
    const xf = Math.round(0.02 * rate);
    music.loops.forEach((loop, k) => {
      const a = Math.round(loop.film * rate);
      const len = Math.round(loop.len * rate);
      for (let i = k ? -xf : 0; i < len; i++) {
        const o = a + i;
        if (o < 0) continue;
        if (o >= n) break;
        const p = loop.song * music.rate + i * ratio;
        if (p < 0) continue;
        // Short cross-fade where the song loops.
        const g = musicGain * duck[o] * (music.gain || 1) * 0.8 * (k && i < 0 ? 1 + i / xf : i > len - xf && k < music.loops.length - 1 ? (len - i) / xf : 1);
        L[o] += hermite(music.left, p) * g;
        R[o] += hermite(music.right, p) * g;
      }
    });
  }

  if (clipGain > 0) for (const c of clips) {
    if (!c.left) continue;
    const ratio = c.rate / rate;
    const len = Math.round(c.dur * rate);
    // Bring every clip to a similar level, without lifting pure noise.
    let e = 0;
    let peak = 0;
    for (let i = 0; i < c.left.length; i += 4) { e += c.left[i] ** 2; peak = Math.max(peak, Math.abs(c.left[i])); }
    const rms = Math.sqrt(e / Math.max(1, c.left.length / 4));
    const g = clipGain * (rms > 0.0005 ? clamp(Math.min(0.13 / rms, 0.95 / Math.max(peak, 0.01)), 0.2, 5) : 0);
    const fade = Math.round(0.035 * rate);
    const a = Math.round(c.at * rate);
    for (let i = 0; i < len && a + i < n; i++) {
      const p = i * ratio;
      if (p >= c.left.length) break;
      const f = Math.min(1, i / fade, (len - i) / fade) * g;
      L[a + i] += hermite(c.left, p) * f;
      R[a + i] += hermite(c.right, p) * f;
    }
  }

  // Fades at the ends and a soft limiter.
  const fi = Math.round(0.02 * rate);
  const fo = Math.round(Math.min(1.2, duration / 6) * rate);
  for (let i = 0; i < n; i++) {
    const f = Math.min(1, i / fi, (n - i) / fo);
    L[i] = limit(L[i] * f);
    R[i] = limit(R[i] * f);
  }
  return { left: L, right: R };
}

const limit = (x) => {
  const a = Math.abs(x);
  return a < 0.75 ? x : Math.sign(x) * (0.75 + 0.23 * Math.tanh((a - 0.75) / 0.23));
};

/** Gain that brings a song to a standard level. */
export function songGain(left) {
  let e = 0;
  for (let i = 0; i < left.length; i += 16) e += left[i] ** 2;
  const rms = Math.sqrt(e / Math.max(1, left.length / 16));
  return rms > 0.001 ? clamp(0.2 / rms, 0.3, 4) : 1;
}
