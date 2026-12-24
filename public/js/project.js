// The montage being worked on: material, choices, plan, soundtrack.
import { makePlan, layout, alternatives, STYLES, triage } from './plan.js';
import { bestStart, songGrid, steadyGrid } from './beat.js';
import { arrangement, TRACKS, SR } from './music.js';
import { readSound, readSong } from './media.js';
import { jobs } from './worker.js';

export const FORMATS = { '9:16': [9, 16], '1:1': [1, 1], '16:9': [16, 9] };

/** Even sizes in pixels, with `q` pixels on the short side. */
export function dims(format, q) {
  const [a, b] = FORMATS[format];
  const k = q / Math.min(a, b);
  return { W: Math.round((a * k) / 2) * 2, H: Math.round((b * k) / 2) * 2 };
}

let worker;
let counter = 0;
const waiting = new Map();

/** Run a job in the worker, or here if workers are not available. */
export function run(job, args) {
  if (worker === undefined) {
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const w = waiting.get(data.n);
        waiting.delete(data.n);
        if (data.error) w?.no(new Error(data.error)); else w?.ok(data.r);
      };
      worker.onerror = () => {
        worker = null;
        for (const w of waiting.values()) w.here();
        waiting.clear();
      };
    } catch { worker = null; }
  }
  const here = () => jobs[job](args);
  if (!worker) return new Promise((ok) => setTimeout(() => ok(here())));
  return new Promise((ok, no) => {
    const n = ++counter;
    waiting.set(n, { ok, no, here: () => { try { ok(here()); } catch (e) { no(e); } } });
    worker.postMessage({ n, job, args });
  });
}

export class Project {
  constructor() {
    this.items = [];
    this.settings = { style: 'travel', length: 30, format: '9:16', title: '', music: 'auto', balance: null, look: 'auto', fill: 'auto' };
    this.song = null;
    this.seed = 1;
    this.plan = null;
    this.sounds = new Map();
    this.tracks = new Map();
  }

  get style() { return STYLES[this.settings.style]; }
  get look() { return this.settings.look === 'auto' ? this.style.look : this.settings.look; }
  get balance() { return this.settings.balance ?? this.style.balance; }

  /** 'none', 'song' or the id of a built-in track. */
  get music() {
    const m = this.settings.music;
    if (m === 'song') return this.song ? 'song' : this.style.music;
    return m === 'auto' ? this.style.music : m;
  }

  get byId() { return new Map(this.items.map((i) => [i.id, i])); }

  async loadSong(file) {
    const s = await readSong(file);
    if (s.left.length / s.rate < 4) throw new Error('short');
    const beats = await run('beats', s);
    this.song = { ...s, ...beats, name: file.name.replace(/\.[^.]+$/, '') };
    return this.song;
  }

  makeGrid() {
    const { length } = this.settings;
    const m = this.music;
    if (m === 'none') return steadyGrid(0.5, length + 30);
    if (m === 'song') return songGrid(this.song, bestStart(this.song, length), length + 30);
    const period = 60 / TRACKS[m].bpm;
    const g = steadyGrid(period, length + 30);
    const plan = arrangement(Math.max(1, Math.round(length / (4 * period))));
    g.energy = g.times.map((_, i) => [0.35, 0.6, 1, 0.3][plan[Math.min(plan.length - 1, i >> 2)]]);
    return g;
  }

  build(seed = this.seed) {
    this.seed = seed;
    this.grid = this.makeGrid();
    this.plan = makePlan({ items: this.items, grid: this.grid, target: this.settings.length, style: this.settings.style, seed });
    return this.plan;
  }

  triage() { return triage(this.items); }

  // ---------- manual changes: each one keeps the cuts on the beat ----------

  relayout(segs) {
    this.plan = layout({ ...this.plan, segs }, this.grid, this.items);
    return this.plan;
  }

  move(i, d) {
    const s = [...this.plan.segs];
    const j = i + d;
    if (j < 0 || j >= s.length) return this.plan;
    [s[i], s[j]] = [s[j], s[i]];
    return this.relayout(s);
  }

  remove(i) { return this.plan.segs.length > 1 ? this.relayout(this.plan.segs.filter((_, k) => k !== i)) : this.plan; }

  /** Longer or shorter by d beats. */
  stretch(i, d) {
    const s = this.plan.segs.map((x, k) => (k === i ? { ...x, beats: Math.max(1, Math.min(24, x.beats + d)) } : x));
    return this.relayout(s);
  }

  options(i) { return alternatives(this.plan, i, this.items); }

  replace(i, alt) {
    const s = this.plan.segs.map((x, k) => (k === i ? { ...x, id: `${x.id}r`, item: alt.item, kind: alt.kind, src: alt.src } : x));
    return this.relayout(s);
  }

  /** Another version of the same moment list, or the saved one back. */
  restore(plan) { this.plan = plan; this.seed = plan.seed; }

  // ---------- sound ----------

  async track(id, beats) {
    const key = `${id}|${Math.ceil(beats / 4)}`;
    if (!this.tracks.has(key)) {
      this.tracks.clear();
      this.tracks.set(key, run('synth', { id, beats }));
    }
    return this.tracks.get(key);
  }

  /** Final stereo soundtrack of the current plan. */
  async soundtrack() {
    const { plan, balance, grid } = this;
    const { duration } = plan;
    let music = null;
    const id = this.music;
    if (id === 'song') {
      const { left, right, rate, gain } = this.song;
      const first = grid.loops[0];
      const a = Math.floor(first.song * rate);
      const n = Math.ceil(Math.min(duration + 1, first.len + 0.1) * rate);
      // Copy only the part that is used.
      music = { left: left.slice(a, a + n), right: right.slice(a, a + n), rate, gain, loops: grid.loops.filter((l) => l.film < duration).map((l) => ({ ...l, song: 0 })) };
    } else if (id !== 'none' && balance > 0) {
      const s = await this.track(id, plan.beats);
      music = { left: s.left, right: s.right, rate: SR, loops: [{ film: 0, song: 0, len: s.left.length / SR }] };
    }
    const clips = [];
    if (!music || balance < 1) {
      const items = this.byId;
      const keep = new Set();
      for (const s of plan.segs) {
        const item = items.get(s.item);
        if (item.kind !== 'video' || !item.media.audio || s.speed < 0.9) continue;
        const key = `${item.id}|${s.src.toFixed(3)}|${s.dur.toFixed(3)}`;
        keep.add(key);
        if (!this.sounds.has(key)) this.sounds.set(key, await readSound(item.media, s.src, s.dur).catch(() => null));
        const snd = this.sounds.get(key);
        if (snd) clips.push({ ...snd, at: s.start, dur: s.dur, speech: s.speech });
      }
      for (const k of this.sounds.keys()) if (!keep.has(k)) this.sounds.delete(k);
    }
    const out = await run('mix', { duration, rate: SR, music, clips, balance });
    return { ...out, rate: SR };
  }
}
