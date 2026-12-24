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

export const FINE = 0.02;

/** One second-order filter; keeps its state between blocks. */
function biquad(b0, b1, b2, a1, a2) {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

/** The "K" weighting of ITU-R BS.1770: how loud a sound seems, not how much energy it has. */
function kWeight(fs) {
  let K = Math.tan((Math.PI * 1681.974450955533) / fs);
  const Vh = 10 ** (3.999843853973347 / 20);
  const Vb = Vh ** 0.4996667741545416;
  let q = K / 0.7071752369554196;
  let a0 = 1 + q + K * K;
  const shelf = biquad((Vh + Vb * q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - Vb * q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - q + K * K) / a0);
  K = Math.tan((Math.PI * 38.13547087602444) / fs);
  q = K / 0.5003270373238773;
  a0 = 1 + q + K * K;
  const high = biquad(1, -2, 1, (2 * (K * K - 1)) / a0, (1 - q + K * K) / a0);
  return (x) => high(shelf(x));
}

/**
 * Follows the sound of a whole clip, however long, block after block: level and weighted power
 * every 20 ms, speech every quarter of a second. Blocks must be consecutive and last a multiple of
 * a quarter of a second.
 */
export class SoundTrace {
  constructor(dur) {
    this.level = new Float32Array(Math.ceil(dur / FINE));
    this.power = new Float32Array(this.level.length);
    this.speech = new Float32Array(Math.ceil(dur / STEP));
    this.loud = new Float32Array(this.speech.length);
  }

  add({ left, right, rate }, start) {
    if (this.rate !== rate) { this.rate = rate; this.k = [kWeight(rate), kWeight(rate)]; }
    const step = Math.max(1, Math.round(rate / 16000));
    const mono = new Float32Array(Math.floor(left.length / step));
    for (let i = 0; i < mono.length; i++) {
      let v = 0;
      for (let j = 0; j < step; j++) v += left[i * step + j] + right[i * step + j];
      mono[i] = v / (2 * step);
    }
    const first = Math.round(start / FINE);
    const n = Math.round(left.length / rate / FINE);
    const [kl, kr] = this.k;
    for (let f = 0; f < n && first + f < this.level.length; f++) {
      const a = Math.round(f * FINE * rate);
      const b = Math.min(left.length, Math.round((f + 1) * FINE * rate));
      let e = 0;
      let p = 0;
      for (let i = a; i < b; i++) {
        const m = (left[i] + right[i]) / 2;
        e += m * m;
        p += kl(left[i]) ** 2 + kr(right[i]) ** 2;
      }
      this.level[first + f] = Math.sqrt(e / Math.max(1, b - a));
      this.power[first + f] = p / Math.max(1, b - a);
    }
    const s = soundProfile(mono, rate / step);
    const at = Math.round(start / STEP);
    for (let i = 0; i < s.speech.length && at + i < this.speech.length; i++) { this.speech[at + i] = s.speech[i]; this.loud[at + i] = s.loud[i]; }
  }
}

/** Loudness in LUFS of some stretches ([{a, b}] in seconds), with the gates of BS.1770. */
export function loudness(power, spans) {
  const blocks = [];
  for (const { a, b } of spans) {
    const end = Math.min(power.length, Math.round(b / FINE));
    for (let i = Math.round(a / FINE); i + 20 <= end; i += 5) {
      let p = 0;
      for (let k = 0; k < 20; k++) p += power[i + k];
      blocks.push(p / 20);
    }
  }
  const lufs = (p) => -0.691 + 10 * Math.log10(p);
  const avg = (l) => l.reduce((x, y) => x + y, 0) / l.length;
  const heard = blocks.filter((p) => p > 0 && lufs(p) > -70);
  if (!heard.length) return -Infinity;
  const gate = lufs(avg(heard)) - 10;
  return lufs(avg(heard.filter((p) => lufs(p) > gate)));
}

/** How far down the music goes at film time t: 1 = normal, `low` = somebody is speaking. */
export function duckAt(t, talk, low = 0.3, down = 0.35, up = 0.9) {
  let g = 1;
  for (const { a, b } of talk) {
    if (a - down > t) break;
    if (t > b + up) continue;
    g = Math.min(g, t < a ? low + ((a - t) / down) * (1 - low) : t > b ? low + ((t - b) / up) * (1 - low) : low);
  }
  return g;
}

/**
 * A piece of the soundtrack of a merge: n samples from film time t0. Pieces computed one by one
 * join without a seam, so a long film never has to be in memory in full.
 * @param {object} o
 * @param {{left,right,rate,from,at,src,dur,gain,fadeIn,fadeOut,tail}[]} o.clips `from`: clip time of
 *   the first sample of left/right; `at`, `src`, `dur`: where the passage sits in film and clip;
 *   `tail`: seconds that go on under the next passage while it fades in
 * @param {{left,right,rate,gain}|null} o.music
 * @param {{a,b}[]} o.talk speech, in film time
 */
export function mergeBlock({ t0, n, rate, clips, music = null, talk = [], duration, fade = 0.12 }) {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (const c of clips) {
    if (!c.left) continue;
    const len = c.dur + c.tail;
    const k = c.rate / rate;
    const lo = c.first ?? 0;
    const hi = (c.last ?? c.left.length) - 1;
    const reach = Math.min(0.15 * c.rate, hi - lo);
    const p0 = (c.src + t0 - c.at - c.from) * c.rate;
    const i0 = Math.max(0, Math.ceil((c.at - t0) * rate));
    const i1 = Math.min(n, Math.ceil((c.at + len - t0) * rate));
    for (let i = i0; i < i1; i++) {
      const x = t0 + i / rate - c.at;
      // Equal power: two different sounds that cross keep the same loudness.
      const f = Math.sin((Math.PI / 2) * Math.min(1, x / c.fadeIn, (len - x) / c.fadeOut)) * c.gain;
      let p = p0 + i * k;
      // Sound tracks often start late or end early by a few hundredths of a second: there the
      // nearest instants are heard backwards, so that the background does not drop out at a join.
      if (p < lo && lo - p < reach) p = 2 * lo - p; else if (p > hi && p - hi < reach) p = 2 * hi - p;
      if (p < lo || p > hi) continue;
      L[i] += hermite(c.left, p) * f;
      R[i] += hermite(c.right, p) * f;
    }
  }
  if (music) {
    // The track goes round, crossing over itself for a second.
    const cross = 1;
    const loop = music.left.length / music.rate - cross;
    let duck = 1;
    for (let i = 0; i < n; i++) {
      const t = t0 + i / rate;
      if (i % 480 === 0) duck = duckAt(t, talk);
      const p = t % loop;
      const g = music.gain * duck * Math.min(1, t / 0.8, (duration - t) / 1.5);
      const f = p < cross && t >= loop ? p / cross : 1;
      L[i] += hermite(music.left, p * music.rate) * g * f;
      R[i] += hermite(music.right, p * music.rate) * g * f;
      if (f < 1) {
        L[i] += hermite(music.left, (p + loop) * music.rate) * g * (1 - f);
        R[i] += hermite(music.right, (p + loop) * music.rate) * g * (1 - f);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const t = t0 + i / rate;
    const f = Math.max(0, Math.min(1, t / 0.01, (duration - t) / fade));
    L[i] = limit(L[i] * f);
    R[i] = limit(R[i] * f);
  }
  return { left: L, right: R };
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
