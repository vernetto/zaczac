// Real-time playback on a canvas, following the audio clock. Also records it, for browsers that
// have no video encoder.
import { Renderer } from './render.js';

export class Player {
  constructor(canvas, { onTime = () => {}, onState = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.onTime = onTime;
    this.onState = onState;
    this.t = 0;
    this.playing = false;
    this.busy = Promise.resolve();
    this.nodes = new Set();
  }

  /** @param {object} scene what Renderer needs, without canvas sizes */
  async load(scene, W, H) {
    this.pause();
    await this.settle();
    await this.renderer?.close();
    this.canvas.width = W;
    this.canvas.height = H;
    this.renderer = new Renderer({ ...scene, W, H, live: true });
    this.duration = scene.plan.duration;
    this.buffer = null;
    this.t = Math.min(this.t, Math.max(0, this.duration - 0.05));
    await this.paint();
  }

  /** @param {object} sound {left, right, rate}, or a FilmSound, which gives it a piece at a time */
  setSound(sound) {
    this.buffer = sound;
    this.ready = null;
    if (this.playing) { const t = this.now(); this.stopSound(); this.startSound(t); }
  }

  settle() { return this.busy.catch(() => {}); }

  paint(t = this.t) {
    const r = this.renderer;
    this.busy = this.settle().then(async () => {
      if (r !== this.renderer || !r) return;
      await r.tidy(t, this.playing ? 0.9 : 0);
      await r.draw(this.ctx, t);
    });
    return this.busy;
  }

  now() {
    if (!this.ac || !this.playing) return this.t;
    const late = this.ac.outputLatency || this.ac.baseLatency || 0;
    return Math.max(this.from, Math.min(this.duration, this.from + this.ac.currentTime - this.zero - (this.dest ? 0 : late)));
  }

  startSound(t) {
    this.from = t;
    this.zero = this.ac.currentTime + 0.06;
    const s = this.buffer;
    if (!s) return;
    if (s.block) { this.feed(s, t, this.ready); return; }
    this.emit(s, this.zero, t);
  }

  emit({ left, right, rate }, when, offset) {
    if (offset * rate >= left.length) return;
    const buffer = new AudioBuffer({ length: Math.max(1, left.length), numberOfChannels: 2, sampleRate: rate });
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    const node = new AudioBufferSourceNode(this.ac, { buffer });
    node.connect(this.dest ?? this.ac.destination);
    node.onended = () => this.nodes.delete(node);
    node.start(when, offset);
    this.nodes.add(node);
  }

  /** Keep a couple of pieces ahead of the playhead; pieces join sample by sample. */
  async feed(s, t, ready) {
    const { zero, from } = this;
    const turn = (this.turn = Symbol('turn'));
    for (let k = Math.floor(t / s.size); k * s.size < this.duration; k++) {
      const b = ready && ready.k === k ? ready.b : await s.block(k).catch(() => null);
      if (this.turn !== turn || !this.playing) return;
      if (b) {
        const at = zero + k * s.size - from;
        const late = Math.max(0, this.ac.currentTime + 0.02 - at, from - k * s.size);
        this.emit(b, at + late, late);
      }
      while (this.turn === turn && this.playing && this.ac.currentTime < zero + (k - 1) * s.size - from + 1) await new Promise((r) => setTimeout(r, 200));
      if (this.turn !== turn || !this.playing) return;
    }
  }

  stopSound() {
    this.turn = null;
    for (const n of this.nodes) { try { n.stop(); } catch { /* not started */ } n.disconnect(); }
    this.nodes.clear();
  }

  /** Must be called from a tap: browsers keep the sound locked until then. */
  async play() {
    if (this.playing || !this.renderer) return;
    this.ac ??= new AudioContext({ latencyHint: 'playback' });
    if (this.ac.state !== 'running') await this.ac.resume();
    if (this.t >= this.duration - 0.06) this.t = 0;
    this.playing = true;
    await this.paint();
    // The first piece of sound must be there before the clock starts.
    this.ready = null;
    if (this.buffer?.block) {
      const k = Math.floor(this.t / this.buffer.size);
      this.ready = { k, b: await this.buffer.block(k).catch(() => null) };
    }
    if (!this.playing) return;
    this.startSound(this.t);
    this.onState(true);
    const run = (this.run = Symbol('run'));
    while (this.playing && this.run === run) {
      const t = this.now();
      this.t = t;
      if (t >= this.duration - 0.01) break;
      this.onTime(t);
      await this.paint(t).catch(() => {});
      await new Promise((r) => (document.hidden ? setTimeout(r, 200) : requestAnimationFrame(r)));
    }
    if (this.run === run && this.playing) {
      this.pause();
      this.t = this.duration;
      this.onTime(this.duration);
      this.onEnd?.();
    }
  }

  pause() {
    if (!this.playing) return;
    this.t = this.now();
    this.playing = false;
    this.stopSound();
    this.renderer?.pause();
    this.onState(false);
  }

  async seek(t) {
    const again = this.playing;
    this.pause();
    this.t = Math.max(0, Math.min(this.duration - 0.03, t));
    this.onTime(this.t);
    // Dragging the bar asks for many positions: draw only the latest.
    this.want = this.t;
    if (!this.seeking) {
      this.seeking = true;
      while (this.want !== null) { const w = this.want; this.want = null; await this.paint(w).catch(() => {}); }
      this.seeking = false;
    }
    if (again) this.play();
  }

  async close() {
    this.pause();
    await this.settle();
    await this.renderer?.close();
    this.renderer = null;
  }
}
