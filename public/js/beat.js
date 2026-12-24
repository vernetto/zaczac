// Beat detection: spectral-flux onsets, autocorrelation tempo, dynamic-programming beat tracking.
// Pure functions on Float32Array: no DOM, usable in a worker and in Node.

const FS = 11025;
const N = 512;
const HOP = 128;
// Kicks, snares and chords mark the beat better than hi-hats and shakers.
const WEIGHT = [1.2, 1.2, 1, 1, 1, 1, 0.9, 0.7, 0.5, 0.35];
export const FRAME_RATE = FS / HOP;

/** Mix to mono and resample to 11025 Hz, averaging the samples in each step as a cheap low-pass. */
export function toMono(channels, sampleRate) {
  const len = channels[0].length;
  const step = sampleRate / FS;
  const out = new Float32Array(Math.floor(len / step));
  const nc = channels.length;
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.min(len, Math.floor((i + 1) * step)));
    let s = 0;
    for (let c = 0; c < nc; c++) for (let j = a; j < b; j++) s += channels[c][j];
    out[i] = s / ((b - a) * nc);
  }
  return out;
}

function makeFFT(n) {
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint16Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let s = 0; s < n; s += size) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step];
          const d = sin[k * step];
          const a = s + k;
          const b = a + half;
          const tr = re[b] * c + im[b] * d;
          const ti = im[b] * c - re[b] * d;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

/** Onset strength for every analysis frame, plus its low-frequency part and the loudness. */
export function onsets(mono) {
  const frames = Math.max(0, Math.floor((mono.length - N) / HOP) + 1);
  const flux = new Float32Array(frames);
  const low = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const fft = makeFFT(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Roughly logarithmic bands, so that a hi-hat does not outweigh a kick drum.
  const edges = [1, 3, 6, 10, 16, 26, 42, 68, 110, 170, 256];
  const nb = edges.length - 1;
  let prev = new Float32Array(nb);
  let prev2 = new Float32Array(nb);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = 0; i < N; i++) {
      const v = mono[f * HOP + i];
      e += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    const cur = new Float32Array(nb);
    for (let b = 0; b < nb; b++) {
      let s = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) s += Math.hypot(re[k], im[k]);
      cur[b] = Math.log1p((30 * s) / (edges[b + 1] - edges[b]));
      if (f > 1) {
        const d = cur[b] - Math.max(prev[b], prev2[b] * 0.98);
        if (d > 0) { flux[f] += d * WEIGHT[b]; if (b < 2) low[f] += d; }
      }
    }
    prev2 = prev;
    prev = cur;
  }
  return { flux: localNorm(flux), low, rms };
}

/** Subtract the local average and divide by the overall deviation. */
function localNorm(x) {
  const n = x.length;
  const r = Math.round(FRAME_RATE * 0.5);
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + x[i];
  const out = new Float32Array(n);
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r);
    const b = Math.min(n, i + r + 1);
    out[i] = Math.max(0, x[i] - (cum[b] - cum[a]) / (b - a));
    ss += out[i] * out[i];
  }
  const sd = Math.sqrt(ss / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) out[i] /= sd;
  return out;
}

/** Tempo in frames per beat, with a confidence between 0 and 1. */
export function tempo(flux) {
  const minLag = Math.floor((60 / 190) * FRAME_RATE);
  const maxLag = Math.ceil((60 / 55) * FRAME_RATE);
  // Smooth a little, so that beats a frame early or late still line up.
  const s = new Float32Array(flux.length);
  for (let i = 0; i < flux.length; i++) {
    s[i] = 0.25 * (flux[i - 1] || 0) + 0.5 * flux[i] + 0.25 * (flux[i + 1] || 0);
  }
  const ac = new Float64Array(maxLag * 4 + 2);
  let zero = 0;
  for (let i = 0; i < s.length; i++) zero += s[i] * s[i];
  for (let lag = 1; lag < ac.length; lag++) {
    let v = 0;
    for (let i = lag; i < s.length; i++) v += s[i] * s[i - lag];
    ac[lag] = v / Math.max(1, s.length - lag);
  }
  zero /= Math.max(1, s.length);
  const at = (x) => {
    const i = Math.floor(x);
    return i + 1 < ac.length ? ac[i] + (ac[i + 1] - ac[i]) * (x - i) : 0;
  };
  // Two and four beats must repeat as well: this rules out dotted rhythms, whose period fits the
  // notes but not the bar.
  let best = 0;
  let bestLag = (60 / 110) * FRAME_RATE;
  for (let lag = minLag; lag <= maxLag; lag += 0.1) {
    const oct = Math.log2(((60 / lag) * FRAME_RATE) / 115);
    const prior = Math.exp(-0.5 * (oct / 0.7) ** 2);
    const v = (at(lag) + 0.6 * at(lag * 2) + 0.1 * at(lag * 3) + 0.9 * at(lag * 4)) * prior;
    if (v > best) { best = v; bestLag = lag; }
  }
  // Average level of the autocorrelation: a real pulse stands well above it.
  let base = 0;
  for (let l = minLag; l < maxLag * 2; l++) base += ac[l];
  base /= maxLag * 2 - minLag;
  const peak = Math.max(at(bestLag), at(Math.round(bestLag)));
  const confidence = zero > 0 ? Math.max(0, Math.min(1, ((peak - base) / zero) * 2)) : 0;
  return { lag: bestLag, confidence };
}

/** Ellis-style dynamic programming: the chain of frames that best follows onsets at a steady tempo. */
export function trackBeats(flux, lag) {
  const n = flux.length;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const from = Math.round(lag / 2);
  const to = Math.round(lag * 2);
  const cost = new Float32Array(to + 1);
  for (let d = from; d <= to; d++) cost[d] = -100 * Math.log(d / lag) ** 2;
  for (let i = 0; i < n; i++) {
    let best = 0;
    let arg = -1;
    for (let d = from; d <= to && d <= i; d++) {
      const v = score[i - d] + cost[d];
      if (v > best) { best = v; arg = i - d; }
    }
    score[i] = flux[i] + best;
    back[i] = arg;
  }
  let end = Math.max(0, n - Math.round(lag));
  for (let i = end; i < n; i++) if (score[i] > score[end]) end = i;
  const beats = [];
  for (let i = end; i >= 0; i = back[i]) beats.push(i);
  return beats.reverse();
}

/**
 * Full analysis of a song.
 * @returns {{bpm:number, confidence:number, beats:number[], downbeat:number, energy:number[], duration:number}}
 *   beats are in seconds; downbeat is the index (0-3) of the first bar start; energy is 0-1 for each beat.
 */
export function analyzeBeats(channels, sampleRate) {
  const duration = channels[0].length / sampleRate;
  const mono = toMono(channels, sampleRate);
  const { flux, low, rms } = onsets(mono);
  let { lag, confidence } = tempo(flux);
  let frames = confidence > 0.06 ? trackBeats(flux, lag) : [];
  if (frames.length < 8) {
    // No clear pulse: use a steady grid, so the montage still works.
    confidence = 0;
    lag = FRAME_RATE * 0.5;
    frames = [];
    for (let i = 0; i < flux.length; i += lag) frames.push(i);
  }
  // A frame sees the onset when it enters the end of the window: shift by about 3/4 of a window.
  const shift = confidence ? (N * 0.75) / FS : 0;
  const beats = frames.map((f) => f / FRAME_RATE + shift);
  if (confidence) {
    // Fill the lead-in, where there may be no drums yet.
    const period = lag / FRAME_RATE;
    while (beats[0] - period > 0) { beats.unshift(beats[0] - period); }
    while (beats[beats.length - 1] + period < duration) beats.push(beats[beats.length - 1] + period);
  }
  const phase = [0, 0, 0, 0];
  const count = [0, 0, 0, 0];
  const energy = [];
  for (let b = 0; b < beats.length; b++) {
    const a = Math.max(0, Math.round((beats[b] - shift) * FRAME_RATE));
    let hit = 0;
    for (let i = Math.max(0, a - 2); i <= a + 2 && i < low.length; i++) hit = Math.max(hit, low[i]);
    phase[b % 4] += hit;
    count[b % 4]++;
    const z = Math.min(rms.length, a + Math.round(lag));
    let e = 0;
    for (let i = a; i < z; i++) e += rms[i];
    energy.push(z > a ? e / (z - a) : 0);
  }
  let downbeat = 0;
  for (let p = 1; p < 4; p++) {
    if (phase[p] / (count[p] || 1) > (phase[downbeat] / (count[downbeat] || 1)) * 1.03) downbeat = p;
  }
  const top = Math.max(...energy, 1e-6);
  return {
    bpm: (60 * FRAME_RATE) / lag,
    confidence,
    beats,
    downbeat,
    energy: energy.map((e) => e / top),
    duration,
  };
}

/** Best place to start a song for a film of `length` seconds: on a bar, early, and in a lively part. */
export function bestStart(song, length) {
  const { beats, energy, downbeat, duration } = song;
  let best = -1;
  let at = downbeat;
  for (let i = downbeat; i < beats.length; i += 4) {
    if (beats[i] + length > duration && i > downbeat) break;
    let e = 0;
    let n = 0;
    for (let j = i; j < beats.length && beats[j] < beats[i] + length; j++) { e += energy[j]; n++; }
    // A step up in energy at the start feels like a "drop".
    const before = i >= 4 ? (energy[i - 1] + energy[i - 2] + energy[i - 3] + energy[i - 4]) / 4 : energy[i];
    const v = e / Math.max(1, n) + 0.3 * Math.max(0, energy[i] - before) - 0.0008 * beats[i];
    if (v > best) { best = v; at = i; }
  }
  return at;
}

/**
 * Beat times in film time (0 = start of the film). When the song ends before the film, it loops
 * from the starting bar.
 * @returns {{times:number[], energy:number[], period:number, loops:{film:number, song:number, len:number}[]}}
 */
export function songGrid(song, startBeat, length) {
  const { beats, energy, duration } = song;
  const usable = beats.filter((b) => b < duration - 0.05).length;
  const bars = Math.max(1, Math.floor((usable - 1 - startBeat) / 4));
  const span = Math.min(usable - 1 - startBeat, bars * 4);
  const period = (beats[startBeat + span] - beats[startBeat]) / span;
  const times = [];
  const en = [];
  const loops = [];
  let film = 0;
  while (film < length + period * 9) {
    const loopLen = beats[startBeat + span] - beats[startBeat];
    loops.push({ film, song: beats[startBeat], len: loopLen });
    for (let i = 0; i < span; i++) {
      times.push(film + beats[startBeat + i] - beats[startBeat]);
      en.push(energy[startBeat + i]);
    }
    film += loopLen;
  }
  return { times, energy: en, period, loops };
}

/** A steady grid for films without music. */
export function steadyGrid(period, length) {
  const n = Math.ceil(length / period) + 10;
  return {
    times: Array.from({ length: n }, (_, i) => i * period),
    energy: new Array(n).fill(0.5),
    period,
    loops: [],
  };
}
