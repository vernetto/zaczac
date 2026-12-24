// Original soundtracks, synthesised note by note: no samples, no third-party music.
// Pure code (no Web Audio), so it runs in a worker and in Node.
import { rng } from './util.js';

export const SR = 48000;

const maj = [0, 4, 7];
const min = [0, 3, 7];
const maj7 = [0, 4, 7, 11];
const min7 = [0, 3, 7, 10];
const add9 = [0, 4, 7, 14];

/**
 * chords: [semitones from the root, shape], one per bar.
 * melody: [beat within a 2-bar phrase, semitones from the root + octave, length in beats].
 */
export const TRACKS = {
  sparks: {
    name: { it: 'Scintille', en: 'Sparks' }, mood: { it: 'dance, allegra', en: 'dance, bright' },
    bpm: 124, root: 57, chords: [[0, min7], [8, maj], [3, maj], [10, maj]],
    melody: [[0, 12, .5], [.75, 15, .5], [1.5, 19, .5], [2.5, 17, .5], [3, 15, .5], [4, 12, .5], [4.75, 10, .5], [5.5, 12, 1], [7, 15, .5], [7.5, 17, .5]],
    lead: 'marimba', chord: 'stab', bass: 'offbeat', drums: 'house',
  },
  compass: {
    name: { it: 'Bussola', en: 'Compass' }, mood: { it: 'solare, in viaggio', en: 'sunny, on the road' },
    bpm: 108, root: 55, chords: [[0, maj], [7, maj], [9, min], [5, maj]],
    melody: [[0, 16, 1], [1, 19, .5], [1.5, 21, 1], [3, 19, .5], [3.5, 16, .5], [4, 14, 1], [5, 16, .5], [5.5, 14, .5], [6, 12, 1.5]],
    lead: 'whistle', chord: 'strum', bass: 'root', drums: 'folk',
  },
  polaroid: {
    name: { it: 'Polaroid', en: 'Polaroid' }, mood: { it: 'dolce, nostalgica', en: 'tender, nostalgic' },
    bpm: 78, root: 53, chords: [[0, maj7], [9, min7], [5, maj7], [7, add9]],
    melody: [[0, 16, 1.5], [1.5, 19, .5], [2, 23, 2], [4, 21, 1], [5, 19, 1], [6, 16, 2]],
    lead: 'bell', chord: 'keys', bass: 'long', drums: 'soft',
  },
  horizon: {
    name: { it: 'Orizzonte', en: 'Horizon' }, mood: { it: 'epica, da cinema', en: 'epic, cinematic' },
    bpm: 92, root: 50, chords: [[0, min], [8, maj], [3, maj], [10, maj]],
    melody: [[0, 12, 2], [2, 15, 1], [3, 14, 1], [4, 19, 3], [7, 17, 1]],
    lead: 'strings', chord: 'pad', bass: 'pulse', drums: 'epic',
  },
  notebook: {
    name: { it: 'Taccuino', en: 'Notebook' }, mood: { it: 'lo-fi, tranquilla', en: 'lo-fi, easy' },
    bpm: 86, root: 56, chords: [[0, maj7], [4, min7], [9, min7], [2, min7]], swing: 0.12,
    melody: [[.5, 19, .5], [1, 16, 1], [2.5, 14, .5], [3, 16, 1], [4.5, 11, .5], [5, 12, 1], [6.5, 16, .5], [7, 14, 1]],
    lead: 'keys', chord: 'keys', bass: 'lazy', drums: 'lofi',
  },
  funfair: {
    name: { it: 'Luna Park', en: 'Funfair' }, mood: { it: 'funk, giocosa', en: 'funky, playful' },
    bpm: 114, root: 52, chords: [[0, min7], [0, min7], [5, maj], [7, min7]],
    melody: [[0, 12, .25], [.5, 12, .25], [1.25, 15, .5], [2, 17, .25], [2.5, 18, .25], [2.75, 19, .75], [4, 22, .5], [4.75, 19, .25], [5.5, 17, .5], [6.5, 15, .25], [7, 12, .5]],
    lead: 'pluck', chord: 'stab', bass: 'funk', drums: 'funk',
  },
};

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

// ---------- instruments: each returns a mono Float32Array ----------

function env(n, attack, decay) {
  const a = Math.max(1, attack * SR);
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) e[i] = Math.min(1, i / a) * Math.exp(-(i / SR) / decay);
  const tail = Math.min(n, 400);
  for (let i = 0; i < tail; i++) e[n - 1 - i] *= i / tail;
  return e;
}

function make(seconds, attack, decay, fn) {
  const n = Math.round(seconds * SR);
  const e = env(n, attack, decay);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = fn(i / SR, i) * e[i];
  return out;
}

function onePole(x, cutoff, high = false) {
  const a = 1 - Math.exp((-2 * Math.PI * cutoff) / SR);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y += a * (x[i] - y);
    x[i] = high ? x[i] - y : y;
  }
  return x;
}

const saw = (p) => 2 * (p - Math.floor(p + 0.5));

const DRUMS = {
  kick: () => make(0.4, 0.001, 0.12, (t) => Math.sin(2 * Math.PI * (48 * t + 5.2 * (1 - Math.exp(-t * 32)))) * 1.1 + (t < 0.004 ? 0.4 : 0)),
  softkick: () => onePole(make(0.4, 0.004, 0.14, (t) => Math.sin(2 * Math.PI * (46 * t + 2.4 * (1 - Math.exp(-t * 26))))), 900),
  snare: (r) => make(0.3, 0.001, 0.08, (t) => (r() * 2 - 1) * 0.75 + Math.sin(2 * Math.PI * 185 * t) * 0.5 * Math.exp(-t * 18)),
  clap: (r) => onePole(make(0.3, 0.001, 0.09, (t) => (r() * 2 - 1) * (t < 0.03 ? (t % 0.011 < 0.005 ? 1 : 0.15) : 0.9)), 900, true),
  hat: (r) => onePole(make(0.08, 0.0005, 0.02, () => r() * 2 - 1), 7000, true),
  open: (r) => onePole(make(0.3, 0.001, 0.09, () => r() * 2 - 1), 6500, true),
  shaker: (r) => onePole(make(0.1, 0.02, 0.035, () => r() * 2 - 1), 5000, true),
  rim: () => make(0.08, 0.0005, 0.014, (t) => Math.sin(2 * Math.PI * 1700 * t) + 0.5 * Math.sin(2 * Math.PI * 820 * t)),
  tom: () => make(0.8, 0.002, 0.24, (t) => Math.sin(2 * Math.PI * (72 * t + 2.2 * (1 - Math.exp(-t * 14))))),
  crash: (r) => onePole(make(1.8, 0.002, 0.5, () => r() * 2 - 1), 4200, true),
  riser: (r) => {
    const n = Math.round(1.6 * SR);
    const x = new Float32Array(n);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n;
      y += (0.02 + 0.5 * p * p) * (r() * 2 - 1 - y);
      x[i] = y * p * p;
    }
    return x;
  },
};

const NOTES = {
  marimba: (f) => make(0.7, 0.002, 0.16, (t) => Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * f * 3.93 * t) * Math.exp(-t * 26)),
  bell: (f) => make(2.2, 0.003, 0.6, (t) => Math.sin(2 * Math.PI * f * t + 1.4 * Math.exp(-t * 5) * Math.sin(2 * Math.PI * f * 3.5 * t)) * 0.8),
  whistle: (f, d) => make(d + 0.12, 0.05, 2.5, (t) => {
    const v = 1 + 0.006 * Math.sin(2 * Math.PI * 5.4 * t) * Math.min(1, t * 4);
    return Math.sin(2 * Math.PI * f * t * v) * 0.7 + 0.08 * Math.sin(4 * Math.PI * f * t);
  }),
  keys: (f, d) => make(d + 0.5, 0.004, 0.75, (t) => Math.sin(2 * Math.PI * f * t + 0.9 * Math.exp(-t * 3) * Math.sin(2 * Math.PI * f * t) + 0.25 * Math.exp(-t * 14) * Math.sin(2 * Math.PI * f * 7 * t)) * (1 + 0.12 * Math.sin(2 * Math.PI * 4.5 * t)) * 0.8),
  strings: (f, d) => onePole(make(d + 0.5, 0.18, 4, (t) => (saw(f * t) + saw(f * 1.004 * t + 0.3) + saw(f * 0.996 * t + 0.7)) / 3), 2400),
  pad: (f, d) => onePole(onePole(make(d + 0.6, 0.35, 5, (t) => (saw(f * t) + saw(f * 1.006 * t + 0.2) + saw(f * 0.994 * t + 0.6)) / 3), 1300), 1800),
  stab: (f) => onePole(make(0.32, 0.002, 0.1, (t) => (saw(f * t) + saw(f * 1.007 * t + 0.4)) / 2), 2600),
  pluck: (f, d, r) => string(f, 0.5, 0.35, r),
  strum: (f, d, r) => string(f, 1.1, 0.5, r),
  bass: (f, d) => onePole(make(Math.max(0.12, d) + 0.05, 0.004, Math.max(0.2, d * 0.9), (t) => saw(f * t) * 0.6 + Math.sin(2 * Math.PI * f * t)), 520),
  sub: (f, d) => make(d + 0.08, 0.01, Math.max(0.4, d), (t) => Math.sin(2 * Math.PI * f * t) + 0.18 * Math.sin(4 * Math.PI * f * t)),
};

/** Karplus-Strong plucked string. */
function string(f, seconds, bright, r) {
  const n = Math.round(seconds * SR);
  const period = SR / f;
  const size = Math.floor(period);
  const frac = period - size;
  const line = new Float32Array(size + 1);
  let y = 0;
  for (let i = 0; i <= size; i++) { y += bright * (r() * 2 - 1 - y); line[i] = y; }
  const out = new Float32Array(n);
  let pos = 0;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const a = line[pos];
    const b = line[(pos + 1) % (size + 1)];
    const v = a + (b - a) * (1 - frac);
    out[i] = v * 2.2 * Math.min(1, (n - i) / 800);
    line[pos] = 0.996 * (0.5 * v + 0.5 * last);
    last = v;
    pos = (pos + 1) % (size + 1);
  }
  return out;
}

// ---------- drum patterns: [instrument, beats within a bar, gain] ----------

const KITS = {
  house: [['kick', [0, 1, 2, 3], .95], ['clap', [1, 3], .42], ['open', [.5, 1.5, 2.5, 3.5], .2], ['hat', [.25, .75, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75], .13]],
  folk: [['kick', [0, 2], .8], ['clap', [1, 3], .4], ['shaker', [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], .26], ['rim', [2.75, 3.5], .12]],
  soft: [['softkick', [0, 2.5], .7], ['rim', [1, 3], .16], ['shaker', [.5, 1.5, 2.5, 3.5], .16]],
  epic: [['tom', [0, .75, 1.5, 2, 3, 3.5], .75], ['kick', [0, 2], .7], ['snare', [1, 3], .26], ['hat', [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], .07]],
  lofi: [['softkick', [0, 1.75, 2.5], .85], ['snare', [1, 3], .26], ['hat', [0, .5, 1, 1.5, 2, 2.5, 3, 3.5], .14]],
  funk: [['kick', [0, 1.5, 2.25], .9], ['snare', [1, 3], .4], ['hat', [0, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5], .13], ['open', [3.75], .16]],
};

const BASS = {
  offbeat: [[.5, 0, .3], [1.5, 0, .3], [2.5, 0, .3], [3.5, 12, .3]],
  root: [[0, 0, 1.2], [1.5, 0, .4], [2, 0, 1.2], [3.5, 7, .4]],
  long: [[0, 0, 2.4], [2.5, 7, 1.3]],
  pulse: [[0, 0, .4], [.5, 0, .4], [1, 0, .4], [1.5, 0, .4], [2, 0, .4], [2.5, 0, .4], [3, 0, .4], [3.5, 0, .4]],
  lazy: [[0, 0, 1.4], [1.75, 0, .5], [2.5, 7, .9]],
  funk: [[0, 0, .4], [.75, 12, .2], [1.5, 0, .3], [2.25, 10, .2], [2.5, 12, .3], [3.25, 7, .2], [3.5, 10, .3]],
};

/**
 * Which layers play in each bar (0 = quiet, 1 = building, 2 = full, 3 = ending), so that the
 * music starts gently, grows and closes exactly with the film.
 */
export function arrangement(bars) {
  const out = [];
  const intro = bars >= 12 ? 2 : bars >= 5 ? 1 : 0;
  for (let b = 0; b < bars; b++) {
    if (b === bars - 1) out.push(3);
    else if (b < intro) out.push(0);
    else if (b < intro * 2) out.push(1);
    // A breather in the middle of long films.
    else if (bars >= 20 && b >= (bars >> 1) && b < (bars >> 1) + 2) out.push(1);
    else out.push(2);
  }
  return out;
}

/**
 * Render a track for a film of `beats` beats (rounded up to whole bars).
 * @returns {{left:Float32Array, right:Float32Array, energy:number[], period:number}}
 */
export function synth(id, beats) {
  const T = TRACKS[id];
  const period = 60 / T.bpm;
  const bars = Math.max(1, Math.ceil(beats / 4));
  const plan = arrangement(bars);
  const n = Math.ceil((bars * 4 * period + 2.2) * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const send = new Float32Array(n);
  const rand = rng(T.bpm * 7919);
  const cache = new Map();
  const get = (kind, inst, f, d) => {
    const key = `${inst}|${f ? f.toFixed(1) : ''}|${d ? d.toFixed(2) : ''}`;
    if (!cache.has(key)) cache.set(key, kind === 'd' ? DRUMS[inst](rand) : NOTES[inst](f, d, rand));
    return cache.get(key);
  };
  const place = (buf, beat, gain, pan = 0, wet = 0.15) => {
    const sw = T.swing && Math.abs((beat % 1) - 0.5) < 0.01 ? T.swing : 0;
    const at = Math.round((beat + sw) * period * SR);
    const gl = gain * Math.min(1, 1 - pan);
    const gr = gain * Math.min(1, 1 + pan);
    for (let i = 0; i < buf.length && at + i < n; i++) {
      const v = buf[i];
      L[at + i] += v * gl;
      R[at + i] += v * gr;
      send[at + i] += v * gain * wet;
    }
  };
  const note = (inst, midi, beat, len, gain, pan, wet) =>
    place(get('n', inst, hz(midi), len * period), beat, gain, pan, wet);

  for (let bar = 0; bar < bars; bar++) {
    const b0 = bar * 4;
    const level = plan[bar];
    const [deg, shape] = T.chords[level === 3 ? 0 : bar % T.chords.length];
    const root = T.root + deg;

    if (level === 3) {
      // Final bar: one hit and a chord that rings out.
      place(get('d', 'kick'), b0, 0.9, 0, 0.2);
      place(get('d', 'crash'), b0, 0.22, 0, 0.3);
      shape.forEach((s, i) => note(T.chord === 'pad' ? 'pad' : 'keys', root + s, b0, 3.4, 0.2, (i - 1) * 0.3, 0.4));
      note('sub', T.root + deg - 12, b0, 3, 0.4, 0, 0);
      note(T.lead, T.root + 24, b0, 2, 0.2, 0, 0.5);
      continue;
    }

    // Drums
    for (const [inst, hits, gain] of KITS[T.drums]) {
      const light = ['hat', 'shaker', 'rim', 'open'].includes(inst);
      if (level === 0 && !light) continue;
      if (level === 1 && (inst === 'clap' || inst === 'snare')) continue;
      hits.forEach((h, i) => place(get('d', inst), b0 + h, gain * (light ? 0.8 + 0.2 * ((i + 1) % 2) : 1), light ? (i % 2 ? 0.25 : -0.25) : 0, light ? 0.08 : 0.06));
    }
    // A fill and a riser before the music opens up.
    if (plan[bar + 1] === 2 && level < 2) {
      place(get('d', 'riser'), b0 + 4 - 1.6 / period, 0.35, 0, 0.3);
      [3, 3.25, 3.5, 3.75].forEach((h, i) => place(get('d', T.drums === 'epic' ? 'tom' : 'snare'), b0 + h, 0.1 + 0.07 * i, 0, 0.1));
    }
    if (level === 2 && plan[bar - 1] !== 2) place(get('d', 'crash'), b0, 0.2, 0.1, 0.3);

    // Harmony
    if (T.chord === 'pad') shape.forEach((s, i) => note('pad', root + s, b0, 4, 0.17, (i - 1) * 0.45, 0.35));
    else if (T.chord === 'keys') shape.forEach((s, i) => { note('keys', root + s, b0 + i * 0.03, 2.4, 0.13, (i - 1) * 0.3, 0.3); if (level) note('keys', root + s, b0 + 2.5, 1.2, 0.09, (1 - i) * 0.3, 0.3); });
    else if (T.chord === 'stab') (T.bass === 'funk' ? [0.5, 1.75, 2.5, 3.5] : [0, 0.75, 1.5, 2.5, 3.25]).forEach((h) => shape.forEach((s, i) => note('stab', root + s + 12, b0 + h, 0.25, level ? 0.1 : 0.07, (i - 1) * 0.5, 0.25)));
    else if (T.chord === 'strum') [0, 1, 1.5, 2.5, 3, 3.5].forEach((h, k) => [...shape, 12].forEach((s, i) => note('strum', root + s + 12, b0 + h + (k % 2 ? 3 - i : i) * 0.018, 1, k % 2 ? 0.12 : 0.17, -0.2 + i * 0.12, 0.18)));

    // Bass
    if (level > 0) for (const [h, s, d] of BASS[T.bass]) {
      const long = T.bass === 'long' || T.bass === 'lazy' || T.bass === 'root';
      let m = root + s - 12;
      while (m > 48) m -= 12;
      note(long ? 'sub' : 'bass', m, b0 + h, d, long ? 0.42 : 0.36, 0, 0);
    }

    // Melody: a two-bar phrase, plain in quiet parts and doubled an octave up when full.
    if (level !== 1) for (const [h, s, d] of T.melody) {
      if (Math.floor(h / 4) !== bar % 2) continue;
      const g = { strings: 0.3, whistle: 0.16, bell: 0.2, marimba: 0.3, keys: 0.2, pluck: 0.3 }[T.lead];
      note(T.lead, T.root + s + (T.lead === 'strings' ? 0 : 12), b0 + (h % 4), d, g * (level ? 1 : 0.75), 0.12, 0.4);
    }
  }

  reverb(send, L, R);
  // Normalise with a gentle saturation.
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 1.7 / (peak || 1);
  for (let i = 0; i < n; i++) { L[i] = Math.tanh(L[i] * g) * 0.86; R[i] = Math.tanh(R[i] * g) * 0.86; }

  const energy = [];
  for (let b = 0; b < bars * 4; b++) energy.push([0.35, 0.6, 1, 0.3][plan[b >> 2]]);
  return { left: L, right: R, energy, period };
}

function reverb(x, L, R) {
  const combs = [[1687, 0], [1801, 1], [2053, 0], [2251, 1], [1933, 0], [2377, 1]];
  const wet = [new Float32Array(x.length), new Float32Array(x.length)];
  for (const [d, ch] of combs) {
    const line = new Float32Array(d);
    const out = wet[ch];
    let p = 0;
    let lp = 0;
    for (let i = 0; i < x.length; i++) {
      const y = line[p];
      lp += 0.45 * (y - lp);
      line[p] = x[i] + lp * 0.8;
      out[i] += y * 0.3;
      if (++p === d) p = 0;
    }
  }
  wet.forEach((w, ch) => {
    const line = new Float32Array(557);
    let p = 0;
    const out = ch ? R : L;
    for (let i = 0; i < w.length; i++) {
      const y = line[p];
      const v = w[i] + y * 0.6;
      line[p] = v;
      out[i] += y - v * 0.6;
      if (++p === 557) p = 0;
    }
  });
}
