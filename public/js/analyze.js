// Looks at every photo and video: samples a few frames a second, measures them, listens to the sound.
import { openFrames, readSound } from './media.js';
import { frameMetrics, marks, isBlurry, isDark, isBurnt, isEmpty, sigDistance } from './metrics.js';
import { soundProfile, STEP } from './sound.js';
import { median, Cancelled } from './util.js';

const SIDE = 256;
const BLOCK = 3;

/**
 * Instants to look at: four a second. Of long clips, evenly spread blocks of three seconds, so
 * that a ten-minute video costs no more than a short one.
 */
export function sampleTimes(dur, budget = 160) {
  const times = [];
  if (dur <= budget * STEP) {
    for (let t = 0; t < dur - 0.03; t += STEP) times.push(t);
    return times.length ? times : [0];
  }
  const blocks = Math.floor((budget * STEP) / BLOCK);
  const gap = (dur - BLOCK) / (blocks - 1);
  for (let b = 0; b < blocks; b++) for (let t = 0; t < BLOCK; t += STEP) times.push(b * gap + t);
  return times;
}

function canvasFor(w, h, side) {
  const k = Math.min(1, side / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(16, Math.round(w * k));
  c.height = Math.max(16, Math.round(h * k));
  return c;
}

/** Halve repeatedly: a single big reduction would skip pixels and invent false sharpness. */
function reduce(src, sw, sh, ctx, tmp) {
  const { width: W, height: H } = ctx.canvas;
  let s = src;
  let w = sw;
  let h = sh;
  while (w > W * 2.2) {
    const nw = Math.max(W, w >> 1);
    const nh = Math.max(H, h >> 1);
    const c = (tmp[nw] ??= Object.assign(document.createElement('canvas'), { width: nw, height: nh }));
    c.getContext('2d').drawImage(s, 0, 0, w, h, 0, 0, nw, nh);
    s = c; w = nw; h = nh;
  }
  ctx.drawImage(s, 0, 0, w, h, 0, 0, W, H);
}

const verdict = (m) => (isDark(m) ? 'dark' : isBurnt(m) ? 'burnt' : isEmpty(m) ? 'empty' : null);

/** @returns {Promise<object>} the item used by plan.js, plus thumbnails */
export async function analyze(id, media, { onProgress = () => {}, signal } = {}) {
  const item = { id, kind: media.kind, dur: media.dur, date: media.date, w: media.w, h: media.h, media, samples: [], thumbs: [] };
  const small = canvasFor(media.w, media.h, SIDE);
  const ctx = small.getContext('2d', { willReadFrequently: true });
  const tmp = {};
  const thumb = () => small.toDataURL('image/jpeg', 0.72);

  if (media.kind === 'photo') {
    const bmp = await createImageBitmap(media.file);
    reduce(bmp, bmp.width, bmp.height, ctx, tmp);
    bmp.close();
    const m = frameMetrics(ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
    delete m.Y;
    item.samples.push({ t: 0, m, q: marks(m).quality, blurry: isBlurry(m), bad: verdict(m), speech: 0, loud: 0, cut: false });
    item.thumbs.push({ t: 0, url: thumb() });
    onProgress(1);
    return item;
  }

  const times = sampleTimes(media.dur);
  // Twice the analysis size: the last reduction is ours, with proper averaging.
  const k = Math.min(1, (SIDE * 2) / Math.max(media.w, media.h));
  const frames = openFrames(media, { width: Math.round(media.w * k), height: Math.round(media.h * k) });
  let prev = null;
  let prevSig = null;
  let prevT = -9;
  try {
    for (let i = 0; i < times.length; i++) {
      if (signal?.aborted) throw new Cancelled();
      const t = times[i];
      const src = await frames.at(t);
      if (!src) continue;
      reduce(src, src.videoWidth || src.width, src.videoHeight || src.height, ctx, tmp);
      const near = t - prevT < STEP * 1.5;
      const m = frameMetrics(ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height, near ? prev : null);
      prev = m.Y;
      delete m.Y;
      const jump = near && prevSig ? sigDistance(m.sig, prevSig) : 0;
      prevSig = m.sig;
      if (!item.thumbs.length || t - item.thumbs.at(-1).t >= 0.99) item.thumbs.push({ t, url: thumb() });
      prevT = t;
      item.samples.push({ t, m, q: marks(m).quality, blurry: isBlurry(m), bad: verdict(m), speech: 0, loud: 0, cut: false, jump });
      onProgress((i + 1) / times.length * 0.9);
      if (i % 6 === 5) await new Promise((r) => setTimeout(r));
    }
  } finally {
    await frames.close();
  }
  if (!item.samples.length) throw new Error('unreadable');

  // A frame much softer than the rest of its clip is shaken or out of focus, whatever its absolute value.
  const mid = median(item.samples.map((s) => s.m.sharp));
  for (const s of item.samples) if (!s.m.flat && s.m.sharp < mid * 0.6) s.blurry = true;

  findCuts(item.samples);
  await listen(item).catch(() => {});
  onProgress(1);
  return item;
}

/**
 * Scene changes: one sudden jump between two calm stretches. A jump among other jumps is just a
 * camera that moves a lot.
 */
export function findCuts(samples) {
  samples.forEach((s, i) => {
    const around = Math.max(samples[i - 1]?.jump ?? 0, samples[i + 1]?.jump ?? 0);
    s.cut = s.jump > 0.55 && s.jump > around * 2.2;
    if (s.cut) s.m.motion = around ? Math.min(s.m.motion, 0.03) : 0;
  });
}

async function listen(item) {
  const { media } = item;
  if (!media.audio) return;
  // Contiguous ranges that were looked at.
  const ranges = [];
  for (const s of item.samples) {
    const r = ranges.at(-1);
    if (r && s.t - r.end < STEP * 1.5) r.end = s.t + STEP; else ranges.push({ start: s.t, end: s.t + STEP });
  }
  for (const r of ranges) {
    const snd = await readSound(media, r.start, r.end - r.start);
    if (!snd) { if (r === ranges[0]) { media.audio = null; } return; }
    const step = Math.max(1, Math.round(snd.rate / 16000));
    const mono = new Float32Array(Math.floor(snd.left.length / step));
    for (let i = 0; i < mono.length; i++) {
      let v = 0;
      for (let j = 0; j < step; j++) v += snd.left[i * step + j] + snd.right[i * step + j];
      mono[i] = v / (2 * step);
    }
    const p = soundProfile(mono, snd.rate / step);
    for (const s of item.samples) {
      const i = Math.round((s.t - r.start) / STEP);
      if (s.t >= r.start && i < p.loud.length) { s.loud = p.loud[i]; s.speech = p.speech[i]; }
    }
  }
}
