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

  setSound({ left, right, rate }) {
    this.buffer = new AudioBuffer({ length: Math.max(1, left.length), numberOfChannels: 2, sampleRate: rate });
    this.buffer.copyToChannel(left, 0);
    this.buffer.copyToChannel(right, 1);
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
    if (!this.buffer) return;
    this.node = new AudioBufferSourceNode(this.ac, { buffer: this.buffer });
    this.node.connect(this.dest ?? this.ac.destination);
    this.node.start(this.zero, t);
  }

  stopSound() {
    try { this.node?.stop(); } catch { /* not started */ }
    this.node?.disconnect();
    this.node = null;
  }

  /** Must be called from a tap: browsers keep the sound locked until then. */
  async play() {
    if (this.playing || !this.renderer) return;
    this.ac ??= new AudioContext({ latencyHint: 'playback' });
    if (this.ac.state !== 'running') await this.ac.resume();
    if (this.t >= this.duration - 0.06) this.t = 0;
    this.playing = true;
    await this.paint();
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
