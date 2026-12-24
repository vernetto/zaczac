// Draws the film, one frame at a time, on a 2D canvas. The preview and the export use this same
// code, so what you see is what you get.
import { openFrames } from './media.js';
import { clamp, lerp, easeInOut, easeOut, smooth, rng } from './util.js';

export const LOOKS = ['natural', 'vivid', 'golden', 'film', 'cinema', 'mono'];
export const TITLE_FONT = '"Bricolage Grotesque Variable", system-ui, sans-serif';

/**
 * How a picture fills a frame of another shape.
 * crop: fill everything, keeping the subject; blur: show (nearly) all on a blurred background.
 * `whole`: crop only a little, and otherwise show really all of it, as a merge should.
 * Returns the source rectangle and the destination rectangle.
 */
export function framing(sw, sh, W, H, { fx = 0.5, fy = 0.5, fill = 'auto', zoom = 1, panX = 0, panY = 0, whole = false } = {}) {
  const sa = sw / sh;
  const da = W / H;
  const kept = Math.min(sa / da, da / sa);
  const crop = fill === 'crop' || (fill === 'auto' && kept >= (whole ? 0.7 : 0.5));
  let dw = W;
  let dh = H;
  if (!crop) {
    // Enlarge beyond a plain fit, cutting a little of the long side, so the subject is not tiny.
    const boost = Math.min(1 / kept, fill === 'blur' || whole ? 1 : 1.5);
    if (sa > da) dh = Math.min(H, (W / sa) * boost); else dw = Math.min(W, H * sa * boost);
  }
  const ta = dw / dh;
  let cw = sa > ta ? sh * ta : sw;
  let ch = sa > ta ? sh : sw / ta;
  cw /= zoom;
  ch /= zoom;
  const cx = clamp(fx * sw + panX * cw, cw / 2, sw - cw / 2);
  const cy = clamp(fy * sh + panY * ch, ch / 2, sh - ch / 2);
  return { crop, sx: cx - cw / 2, sy: cy - ch / 2, sw: cw, sh: ch, dx: (W - dw) / 2, dy: (H - dh) / 2, dw, dh };
}

/** What is on screen at time t: one moment, or two during a transition. */
export function sceneAt(segs, t) {
  let i = segs.findIndex((s) => t < s.start + s.dur);
  if (i < 0) i = segs.length - 1;
  const next = segs[i + 1];
  if (next && next.tdur && t >= next.start - next.lead) i++;
  const s = segs[i];
  const p = s.tdur ? (t - s.start + s.lead) / s.tdur : 1;
  return p < 1 && i > 0 ? { cur: s, out: segs[i - 1], p: clamp(p, 0, 1) } : { cur: s, out: null, p: 1 };
}

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });

export class Renderer {
  /**
   * @param {object} o plan, items (Map id -> item), grid, W, H, look, fill, title, pulse, live.
   *   A plan of merge.js (mode 'merge') has no beat, no closing fade and gentler framing.
   */
  constructor(o) {
    Object.assign(this, o);
    this.open = new Map();
    this.a = canvas(this.W, this.H);
    this.b = canvas(this.W, this.H);
    this.t1 = canvas(this.W / 20, this.H / 20);
    this.t2 = canvas(this.W / 5, this.H / 5);
    this.beatAt = 0;
  }

  /** Decode size for a clip: enough to cover the frame, never larger than the original. */
  size(item) {
    const k = Math.min(1, Math.max(this.W / item.w, this.H / item.h) * 1.08);
    return { width: Math.max(2, Math.round(item.w * k)), height: Math.max(2, Math.round(item.h * k)) };
  }

  source(seg) {
    let s = this.open.get(seg.id);
    if (!s) {
      const item = this.items.get(seg.item);
      s = item.kind === 'photo' ? new Still(item, this.size(item)) : openFrames(item.media, { ...this.size(item), live: this.live });
      this.open.set(seg.id, s);
    }
    return s;
  }

  srcTime(seg, t) { return seg.src + (t - seg.start) * seg.speed; }

  /** Close what is no longer needed and, in the preview, get the next clip ready. */
  async tidy(t, ahead) {
    const near = (s) => t >= s.start - s.lead - 0.05 - ahead && t < s.start + s.dur + 0.5;
    for (const [id, src] of this.open) {
      const seg = this.plan.segs.find((s) => s.id === id);
      if (!seg || !near(seg)) { this.open.delete(id); await src.close(); }
    }
    if (ahead) for (const s of this.plan.segs) {
      if (near(s) && !this.open.has(s.id)) this.source(s).at(this.srcTime(s, s.start - s.lead)).catch(() => {});
    }
  }

  async frame(seg, t) {
    const src = this.source(seg);
    try {
      const f = await src.at(this.srcTime(seg, t));
      if (this.live && src.play) src.play(seg.speed);
      if (f) this.failed = false;
      return f;
    } catch (e) {
      if (!this.live) throw e;
      return null;
    }
  }

  async draw(ctx, t) {
    const { W, H, plan } = this;
    const { cur, out, p } = sceneAt(plan.segs, t);
    const f = await this.frame(cur, t);
    const g = out ? await this.frame(out, t) : null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (!out) this.layer(ctx, cur, f, t);
    else {
      this.layer(this.a.getContext('2d'), out, g, t);
      this.layer(this.b.getContext('2d'), cur, f, t);
      this.transition(ctx, cur, p);
    }
    this.grade(ctx, t);
    if (this.title) this.drawTitle(ctx, t);
    if (plan.mode === 'merge') return;
    const end = plan.duration - t;
    const fade = Math.min(0.7, plan.duration / 8);
    if (end < fade) {
      ctx.globalAlpha = clamp(1 - end / fade, 0, 1);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }

  layer(ctx, seg, src, t) {
    const { W, H } = this;
    const merge = this.plan.mode === 'merge';
    if (!src) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }
    const sw = src.videoWidth || src.width;
    const sh = src.videoHeight || src.height;
    const q = clamp((t - seg.start + seg.lead) / (seg.dur + seg.lead + 0.35), 0, 1);
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    if (seg.kind === 'photo') {
      // Ken Burns: slow zoom towards (or away from) the subject, with a slight drift.
      const amount = 0.1 + Math.min(0.08, seg.dur * 0.02);
      const e = lerp(q, smooth(q), 0.5);
      zoom = 1.02 + amount * (seg.kb.zoom > 0 ? e : 1 - e);
      panX = seg.kb.dx * 0.035 * (e - 0.5) * 2;
      panY = seg.kb.dy * 0.035 * (e - 0.5) * 2;
    }
    if (this.pulse) zoom *= 1 + 0.035 * this.pulse * this.beatPulse(t);
    const r = framing(sw, sh, W, H, { fx: seg.fx, fy: seg.fy, fill: this.fill, zoom, panX, panY, whole: merge });
    if (!r.crop) {
      const cover = framing(sw, sh, W, H, { fx: seg.fx, fy: seg.fy, fill: 'crop', zoom: 1.1 });
      // Blur without ctx.filter, which Safari lacks: shrink, smear, enlarge.
      const { t1, t2 } = this;
      const c1 = t1.getContext('2d');
      const c2 = t2.getContext('2d');
      c1.imageSmoothingQuality = c2.imageSmoothingQuality = 'high';
      c2.drawImage(src, cover.sx, cover.sy, cover.sw, cover.sh, 0, 0, t2.width, t2.height);
      c1.drawImage(t2, 0, 0, t1.width, t1.height);
      for (const d of [2, 1, 2, 1]) {
        c1.globalAlpha = 0.5;
        c1.drawImage(t1, d, 0);
        c1.globalAlpha = 0.34;
        c1.drawImage(t1, -d, 0);
        c1.globalAlpha = 0.5;
        c1.drawImage(t1, 0, d);
        c1.globalAlpha = 0.34;
        c1.drawImage(t1, 0, -d);
      }
      c1.globalAlpha = 1;
      c2.drawImage(t1, 0, 0, t2.width, t2.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(t2, 0, 0, W, H);
      ctx.fillStyle = 'rgba(8,8,24,.34)';
      ctx.fillRect(0, 0, W, H);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
    if (merge) { this.match(ctx, seg.tone); return; }
    // Lift dark shots a little.
    const lift = clamp((0.34 - (seg.luma ?? 0.5)) * 2, 0, 0.5);
    if (lift > 0.02) {
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = `rgba(255,255,255,${lift})`;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  /** Multiply red, green and blue by `tone`, with blend modes only. */
  match(ctx, tone) {
    if (!tone) return;
    const wash = (op, f) => {
      const c = tone.map(f);
      ctx.globalCompositeOperation = op;
      ctx.fillStyle = `rgb(${c.join(',')})`;
      ctx.fillRect(0, 0, this.W, this.H);
    };
    // Dividing by (1 - x) brightens, multiplying darkens.
    if (tone.some((g) => g > 1)) wash('color-dodge', (g) => (g > 1 ? Math.round(255 * (1 - 1 / g)) : 0));
    if (tone.some((g) => g < 1)) wash('multiply', (g) => (g < 1 ? Math.round(255 * g) : 255));
    ctx.globalCompositeOperation = 'source-over';
  }

  /** 1 on the beat, falling to 0 before the next. */
  beatPulse(t) {
    const g = this.grid.times;
    if (g[this.beatAt] > t) this.beatAt = 0;
    while (g[this.beatAt + 1] <= t) this.beatAt++;
    const x = (t - g[this.beatAt]) / this.grid.period;
    return x < 0 ? 0 : (1 - clamp(x * 1.6, 0, 1)) ** 2 * (0.4 + 0.6 * (this.grid.energy[this.beatAt] ?? 0.5));
  }

  transition(ctx, seg, p) {
    const { W, H, a, b } = this;
    const e = easeInOut(p);
    if (seg.trans === 'fade') {
      ctx.drawImage(a, 0, 0);
      ctx.globalAlpha = smooth(p);
      ctx.drawImage(b, 0, 0);
      ctx.globalAlpha = 1;
    } else if (seg.trans === 'dip') {
      ctx.drawImage(p < 0.5 ? a : b, 0, 0);
      ctx.fillStyle = `rgba(0,0,0,${1 - Math.abs(p - 0.5) * 2})`;
      ctx.fillRect(0, 0, W, H);
    } else if (seg.trans === 'slide') {
      const [dx, dy] = [[-1, 0], [1, 0], [0, -1], [0, 1]][seg.dir % 4];
      ctx.drawImage(a, dx * e * W, dy * e * H);
      ctx.drawImage(b, dx * (e - 1) * W, dy * (e - 1) * H);
    } else if (seg.trans === 'zoom') {
      const zoomed = (img, z, alpha) => {
        ctx.globalAlpha = alpha;
        ctx.drawImage(img, (W - W * z) / 2, (H - H * z) / 2, W * z, H * z);
      };
      zoomed(b, 1.35 - 0.35 * easeOut(p), 1);
      zoomed(a, 1 + 0.5 * p, 1 - smooth(clamp(p * 1.6, 0, 1)));
      ctx.globalAlpha = 1;
    } else if (seg.trans === 'zac') {
      // The house cut: the old picture is sliced along a diagonal and the halves slide apart.
      ctx.drawImage(b, 0, 0);
      const tilt = seg.dir % 2 ? 0.16 : -0.16;
      const y0 = H * (0.5 + tilt);
      const y1 = H * (0.5 - tilt);
      const n = Math.hypot(W, y1 - y0);
      const move = e * (H * 0.72);
      for (const up of [true, false]) {
        ctx.save();
        const s = up ? -1 : 1;
        ctx.translate((-(y1 - y0) / n) * move * s, (W / n) * move * s);
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(W, y1);
        ctx.lineTo(W, up ? -H : 2 * H);
        ctx.lineTo(0, up ? -H : 2 * H);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(a, 0, 0);
        ctx.restore();
      }
    } else {
      ctx.drawImage(b, 0, 0);
      if (seg.trans === 'flash') {
        ctx.fillStyle = `rgba(255,255,255,${0.6 * (1 - p) ** 2})`;
        ctx.fillRect(0, 0, W, H);
      }
    }
  }

  /** Colour looks made of blend modes only, which every browser draws the same way. */
  grade(ctx, t) {
    const { W, H, look } = this;
    const wash = (op, colour) => { ctx.globalCompositeOperation = op; ctx.fillStyle = colour; ctx.fillRect(0, 0, W, H); };
    const self = (op, alpha) => {
      const c = this.a.getContext('2d');
      c.drawImage(ctx.canvas, 0, 0, W, H);
      ctx.globalCompositeOperation = op;
      ctx.globalAlpha = alpha;
      ctx.drawImage(this.a, 0, 0);
      ctx.globalAlpha = 1;
    };
    if (look === 'vivid') { self('soft-light', 0.5); wash('soft-light', 'rgba(255,240,225,.12)'); }
    if (look === 'golden') { wash('soft-light', 'rgba(255,170,70,.34)'); wash('screen', 'rgba(60,22,0,.35)'); this.vignette(ctx, 0.22); }
    if (look === 'film') { wash('soft-light', 'rgba(250,206,150,.4)'); wash('lighten', 'rgb(34,28,40)'); this.vignette(ctx, 0.2); this.grain(ctx, t, 0.09); }
    if (look === 'cinema') { self('soft-light', 0.4); wash('screen', 'rgba(0,38,52,.55)'); wash('soft-light', 'rgba(255,150,80,.2)'); this.vignette(ctx, 0.34); }
    if (look === 'mono') { wash('saturation', 'rgb(128,128,128)'); self('soft-light', 0.45); this.vignette(ctx, 0.25); this.grain(ctx, t, 0.08); }
    ctx.globalCompositeOperation = 'source-over';
  }

  vignette(ctx, amount) {
    const { W, H } = this;
    if (!this.vig) {
      this.vig = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.hypot(W, H) * 0.56);
      this.vig.addColorStop(0, 'rgba(0,0,0,0)');
      this.vig.addColorStop(1, `rgba(0,0,0,${amount})`);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.vig;
    ctx.fillRect(0, 0, W, H);
  }

  grain(ctx, t, amount) {
    const S = 256;
    if (!this.noise) {
      this.noise = canvas(S, S);
      const c = this.noise.getContext('2d');
      const d = c.createImageData(S, S);
      const r = rng(77);
      for (let i = 0; i < S * S; i++) { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = r() * 255; d.data[i * 4 + 3] = 255; }
      c.putImageData(d, 0, 0);
    }
    const r = rng(1 + Math.floor(t * 12));
    const ox = -Math.floor(r() * S);
    const oy = -Math.floor(r() * S);
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = amount;
    for (let y = oy; y < this.H; y += S) for (let x = ox; x < this.W; x += S) ctx.drawImage(this.noise, x, y);
    ctx.globalAlpha = 1;
  }

  drawTitle(ctx, t) {
    const { W, H } = this;
    const stay = Math.min(3.4, this.plan.duration * 0.45);
    if (t > stay) return;
    const lines = (this.lines ??= this.wrapTitle(ctx));
    const { size, rows } = lines;
    const out = clamp((stay - t) / 0.35, 0, 1);
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `800 ${size}px ${TITLE_FONT}`;
    const lh = size * 1.04;
    const top = (H - lh * rows.length) / 2 + size * 0.8;
    let k = 0;
    rows.forEach((words, r) => {
      const widths = words.map((w) => ctx.measureText(w).width);
      const gap = size * 0.24;
      let x = (W - widths.reduce((a, b) => a + b, 0) - gap * (words.length - 1)) / 2;
      words.forEach((w, i) => {
        // Words come in one after the other.
        const p = easeOut(clamp((t - 0.12 - k++ * 0.1) / 0.4, 0, 1));
        ctx.globalAlpha = p * out;
        const y = top + r * lh + (1 - p) * size * 0.5;
        ctx.shadowColor = 'rgba(0,0,0,.55)';
        ctx.shadowBlur = size * 0.3;
        ctx.shadowOffsetY = size * 0.04;
        ctx.fillStyle = '#fff';
        ctx.fillText(w, x, y);
        x += widths[i] + gap;
      });
    });
    ctx.restore();
  }

  wrapTitle(ctx) {
    const { W, H } = this;
    const words = this.title.trim().split(/\s+/);
    for (let size = Math.min(W, H) * 0.17; ; size *= 0.92) {
      ctx.font = `800 ${size}px ${TITLE_FONT}`;
      const rows = [[]];
      let ok = true;
      for (const w of words) {
        if (ctx.measureText(w).width > W * 0.86) ok = false;
        const row = rows.at(-1);
        if (row.length && ctx.measureText([...row, w].join(' ')).width > W * 0.86) rows.push([w]); else row.push(w);
      }
      if ((ok && rows.length <= 3) || size < 14) return { size, rows };
    }
  }

  pause() { for (const s of this.open.values()) s.pause?.(); }

  async close() {
    const all = [...this.open.values()];
    this.open.clear();
    await Promise.all(all.map((s) => s.close()));
  }
}

/** A photo, decoded at the size it will be drawn. */
class Still {
  constructor(item, size) { this.item = item; this.want = size; }

  async at() {
    this.loading ??= createImageBitmap(this.item.media.file, {
      // Room for the slow zoom.
      resizeWidth: Math.min(this.item.w, Math.round(this.want.width * 1.12)),
      resizeHeight: Math.min(this.item.h, Math.round(this.want.height * 1.12)),
      resizeQuality: 'high',
    }).catch(() => createImageBitmap(this.item.media.file));
    return this.loading;
  }

  async close() { (await this.loading?.catch(() => null))?.close(); }
}
