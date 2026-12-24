// Looks at every photo and video: samples a few frames a second, measures them, listens to the sound.
import { openFrames, readSound, lookTimes, glimpses } from './media.js';
import { frameMetrics, marks, isBlurry, isDark, isBurnt, isEmpty, sigDistance } from './metrics.js';
import { SoundTrace, STEP } from './sound.js';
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

const DENSE = 40;
const ENDS = 4;
const LISTEN = 20;

/**
 * Looks at a whole file and listens to all of it.
 * The result has `scan`, samples over the whole length for merge.js, and `samples`, those of plan.js:
 * the same list for short clips; for long ones `deepen` finds them when they are needed.
 */
export async function analyze(id, media, { onProgress = () => {}, signal } = {}) {
  const item = { id, kind: media.kind, dur: media.dur, date: media.date, dateFrom: media.dateFrom, name: media.file.name, fps: media.fps, w: media.w, h: media.h, media, samples: [], thumbs: [] };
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
    item.scan = item.samples;
    item.thumbs.push({ t: 0, url: thumb() });
    onProgress(1);
    return item;
  }

  const eye = new Eye(media, small, ctx, tmp);
  const long = media.dur > DENSE;
  // A long file keeps a thumbnail every few seconds, not every second.
  const every = Math.max(0.99, media.dur / 60);
  const look = (list, share) => eye.look(list, signal, (t, i, n) => {
    if (!item.thumbs.length || t - item.thumbs.at(-1).t >= every) item.thumbs.push({ t, url: thumb() });
    onProgress(share[0] + ((i + 1) / n) * (share[1] - share[0]));
  });
  if (!long) item.scan = await look(sampleTimes(media.dur), [0, 0.85]);
  else {
    // The ends closely, where phones are raised and put away; the middle about once a second.
    const ends = [];
    for (let t = 0; t < ENDS; t += STEP) ends.push(t);
    const tail = [];
    for (let t = media.dur - ENDS; t < media.dur - 0.03; t += STEP) tail.push(t);
    const step = Math.max(1, (media.dur - 2 * ENDS) / 900);
    const head = await look(ends, [0, 0.06]);
    const mid = await eye.glance(await lookTimes(media, ENDS, media.dur - ENDS - 0.2, step), signal, (t, i, n) => {
      if (t - item.thumbs.at(-1).t >= every) item.thumbs.push({ t, url: thumb() });
      onProgress(0.06 + ((i + 1) / n) * 0.7);
    });
    item.scan = [...head, ...mid, ...(await look(tail, [0.76, 0.82]))];
  }
  if (!item.scan.length) throw new Error('unreadable');
  judge(item.scan);
  item.samples = item.scan;
  item.shallow = long;
  await listen(item, signal, (p) => onProgress(0.85 + p * 0.15)).catch((e) => { if (e instanceof Cancelled) throw e; });
  onProgress(1);
  return item;
}

/** The close samples that the montage on the beat needs, for clips so far only skimmed. */
export async function deepen(item, { onProgress = () => {}, signal } = {}) {
  if (!item.shallow) return;
  const small = canvasFor(item.w, item.h, SIDE);
  const eye = new Eye(item.media, small, small.getContext('2d', { willReadFrequently: true }), {});
  const s = await eye.look(sampleTimes(item.dur), signal, (t, i, n) => onProgress((i + 1) / n));
  if (s.length) { judge(s); hear(item, s); item.samples = s; }
  item.shallow = false;
}

/** Measures frames of one video. */
class Eye {
  constructor(media, small, ctx, tmp) {
    Object.assign(this, { media, small, ctx, tmp });
    // Twice the analysis size: the last reduction is ours, with proper averaging.
    const k = Math.min(1, (SIDE * 2) / Math.max(media.w, media.h));
    this.size = { width: Math.round(media.w * k), height: Math.round(media.h * k) };
    this.prev = null;
    this.sig = null;
    this.t = -9;
  }

  measure(src, t, reach) {
    const { small, ctx } = this;
    reduce(src, src.videoWidth || src.width, src.videoHeight || src.height, ctx, this.tmp);
    const linked = t - this.t < reach;
    const m = frameMetrics(ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height, linked ? this.prev : null);
    const jump = linked && this.sig ? sigDistance(m.sig, this.sig) : 0;
    this.prev = m.Y;
    this.sig = m.sig;
    delete m.Y;
    // `near`: compared with a quarter of a second before, so its motion can say "shaky".
    const near = linked && t - this.t < STEP * 1.5;
    if (!linked) m.peak = 1;
    this.t = t;
    return { t, m, q: marks(m).quality, blurry: isBlurry(m), bad: verdict(m), speech: 0, loud: 0, cut: false, jump, near };
  }

  async look(times, signal, each) {
    const frames = openFrames(this.media, this.size);
    const out = [];
    try {
      for (let i = 0; i < times.length; i++) {
        if (signal?.aborted) throw new Cancelled();
        const src = await frames.at(times[i]);
        if (!src) continue;
        out.push(this.measure(src, times[i], STEP * 1.5));
        each(times[i], i, times.length);
        if (i % 6 === 5) await new Promise((r) => setTimeout(r));
      }
    } finally {
      await frames.close();
    }
    return out;
  }

  async glance(times, signal, each) {
    const out = [];
    const gap = times.length > 1 ? (times.at(-1) - times[0]) / (times.length - 1) : 1;
    let i = 0;
    for await (const [t, src] of glimpses(this.media, times, this.size)) {
      if (signal?.aborted) throw new Cancelled();
      if (src) { out.push(this.measure(src, t, gap * 2.5)); each(t, i, times.length); }
      if (++i % 6 === 5) await new Promise((r) => setTimeout(r));
    }
    return out;
  }
}

function judge(samples) {
  // A frame much softer than the rest of its clip is shaken or out of focus, whatever its absolute value.
  const mid = median(samples.map((s) => s.m.sharp));
  for (const s of samples) if (!s.m.flat && s.m.sharp < mid * 0.6) s.blurry = true;
  findCuts(samples);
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

/** The whole sound of a clip, twenty seconds at a time. */
async function listen(item, signal, onProgress) {
  const { media } = item;
  if (!media.audio) return;
  const trace = new SoundTrace(media.dur);
  for (let t = 0; t < media.dur - 0.01; t += LISTEN) {
    if (signal?.aborted) throw new Cancelled();
    const snd = await readSound(media, t, Math.min(LISTEN, media.dur - t));
    if (snd) trace.add(snd, t);
    onProgress(Math.min(1, (t + LISTEN) / media.dur));
    await new Promise((r) => setTimeout(r));
  }
  if (!trace.rate) { media.audio = null; return; }
  item.sound = { level: trace.level, power: trace.power, speech: trace.speech, loud: trace.loud, rate: trace.rate };
  hear(item, item.scan);
}

function hear(item, samples) {
  if (!item.sound) return;
  for (const s of samples) {
    const i = Math.min(item.sound.speech.length - 1, Math.round(s.t / STEP));
    s.loud = item.sound.loud[i];
    s.speech = item.sound.speech[i];
  }
}
