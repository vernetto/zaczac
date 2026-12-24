// The montage being worked on: material, choices, plan, soundtrack.
import { makePlan, layout, alternatives, STYLES, triage } from './plan.js';
import { makeMerge, newChoices, naturalShape } from './merge.js';
import { mergeBlock } from './sound.js';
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

const JOIN = 0.04;

/** The soundtrack of a merge, made on request in pieces of a few seconds. */
export class FilmSound {
  constructor(plan, items, music, level) {
    Object.assign(this, { plan, items, music, level });
    this.rate = SR;
    this.size = 8;
    this.length = Math.round(plan.duration * SR);
    this.cache = new Map();
  }

  /** Stereo samples of the k-th piece. */
  block(k) {
    if (!this.cache.has(k)) {
      if (this.cache.size > 2) this.cache.delete(this.cache.keys().next().value);
      const job = this.make(k);
      job.catch(() => this.cache.delete(k));
      this.cache.set(k, job);
    }
    return this.cache.get(k);
  }

  async make(k) {
    const { plan, items, rate, size } = this;
    const t0 = k * size;
    const n = Math.min(size * rate, this.length - t0 * rate);
    const t1 = t0 + n / rate;
    const clips = [];
    for (const [i, s] of plan.segs.entries()) {
      const next = plan.segs[i + 1];
      // In a dissolve the passages already overlap; at a straight cut the old one goes on for an
      // instant under the new one, so there is neither a click nor a hole.
      const tail = !next || next.tdur ? 0 : JOIN;
      if (s.start >= t1 || s.start + s.dur + tail <= t0) continue;
      const { media, sound } = items.get(s.item);
      if (!media.audio || !sound) continue;
      const from = Math.max(0, s.src + Math.max(0, t0 - s.start) - 0.01);
      const to = s.src + Math.min(s.dur + tail, t1 - s.start) + 0.01;
      // On whole samples, so that pieces read one by one fall on the same grid.
      const start = Math.floor(from * sound.rate) / sound.rate;
      const snd = await readSound(media, start, to - start);
      if (!snd) continue;
      // Encoders let the very end of a track die away: do not rely on its last instants.
      if (snd.last < snd.left.length - 2 && snd.last > 0.2 * snd.rate) snd.last -= Math.round(0.03 * snd.rate);
      clips.push({ ...snd, from: start, at: s.start, src: s.src, dur: s.dur, gain: s.gain, tail, fadeIn: s.tdur || (i ? JOIN : 0.01), fadeOut: next?.tdur || JOIN });
    }
    const film = mergeBlock({ t0, n, rate, clips, talk: plan.talk, duration: plan.duration, music: this.music && { ...this.music, gain: this.music.gain * this.level } });
    return { ...film, rate };
  }
}

export class Project {
  constructor() {
    // 'merge': files one after the other, whole and in order. 'beat': short moments on the music.
    this.mode = 'merge';
    this.choices = newChoices();
    this.items = [];
    this.settings = { style: 'travel', length: 30, format: '9:16', mergeFormat: 'auto', mergeMusic: 'none', mergeLevel: 0.3, mergeLook: 'natural', title: '', music: 'auto', balance: null, look: 'auto', fill: 'auto' };
    this.song = null;
    this.seed = 1;
    this.plan = null;
    this.sounds = new Map();
    this.tracks = new Map();
  }

  get merging() { return this.mode === 'merge'; }
  /** Shape of the film: in a merge, unless chosen, the one of most of the material. */
  get format() {
    if (!this.merging) return this.settings.format;
    return this.settings.mergeFormat === 'auto' ? this.shape?.format ?? '9:16' : this.settings.mergeFormat;
  }
  get style() { return STYLES[this.settings.style]; }
  get look() { if (this.merging) return this.settings.mergeLook; return this.settings.look === 'auto' ? this.style.look : this.settings.look; }
  get balance() { return this.settings.balance ?? this.style.balance; }

  /** 'none', 'song' or the id of a built-in track. */
  get music() {
    const m = this.merging ? this.settings.mergeMusic : this.settings.music;
    if (m === 'song') return this.song ? 'song' : this.merging ? 'none' : this.style.music;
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

  // ---------- merge ----------

  merge(choices = this.choices) {
    this.choices = choices;
    const first = makeMerge(this.items, choices);
    this.shape = naturalShape(this.items, first.files);
    this.plan = this.shape.fps === first.fps ? first : makeMerge(this.items, choices, this.shape.fps);
    this.plan.choices = choices;
    return this.plan;
  }

  /** Same film with something changed in the choices. */
  choose(change) { return this.merge({ ...this.choices, ...change }); }

  /** Move a file so that it becomes the `to`-th. */
  reorder(id, to) {
    const order = this.plan.files.map((f) => f.id).filter((x) => x !== id);
    order.splice(to, 0, id);
    return this.choose({ order });
  }

  /** Put back (or take away again) one removed part. */
  putBack(key, on) { return this.choose({ back: on ? [...this.choices.back, key] : this.choices.back.filter((k) => k !== key) }); }

  /** 'in' = the whole file, in full; 'out' = none of it; null = as ZacZac decides. */
  whole(id, how) {
    const whole = { ...this.choices.whole };
    if (how) whole[id] = how; else delete whole[id];
    return this.choose({ whole });
  }

  /** The same film with straight cuts only, for joining files without encoding the pictures again. */
  plainPlan() { return makeMerge(this.items, { ...this.choices, plain: true }, this.shape.fps); }

  async mergeSound(plan = this.plan) {
    const id = this.music;
    let music = null;
    if (id === 'song') music = this.song;
    else if (id !== 'none') music = { ...(await this.track(id, 128)), rate: SR, gain: 1 };
    return new FilmSound(plan, this.byId, music, this.settings.mergeLevel);
  }

  triage() {
    if (!this.merging) return triage(this.items);
    const { files } = makeMerge(this.items, { ...newChoices(), all: this.choices.all });
    return { rejected: files.filter((f) => !f.on).map(({ id, why }) => ({ id, why })) };
  }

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
  restore(plan) {
    if (plan.mode === 'merge') { this.merge(plan.choices); return; }
    this.plan = plan;
    this.seed = plan.seed;
  }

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
    if (this.plan.mode === 'merge') return this.mergeSound();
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
