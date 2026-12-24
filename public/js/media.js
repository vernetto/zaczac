// Reading photos and videos: WebCodecs through Mediabunny when the browser can, the <video>
// element otherwise. Never keeps more than a couple of decoded frames per open clip.
import { clamp } from './util.js';

let mb;
export const mediabunny = () => (mb ??= import('../vendor/mediabunny.min.mjs'));

const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|3gp)$/i.test(f.name);
const isPhoto = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|avif|gif|heic|heif)$/i.test(f.name);
export const kindOf = (f) => (isVideo(f) ? 'video' : isPhoto(f) ? 'photo' : null);

/** Identify a file. Throws if this browser cannot open it. */
export async function openMedia(file) {
  if (kindOf(file) === 'photo') {
    const bmp = await createImageBitmap(file);
    const taken = await exifDate(file);
    const out = { kind: 'photo', file, w: bmp.width, h: bmp.height, dur: 0, date: taken || file.lastModified, dateFrom: taken ? 'inside' : 'file' };
    bmp.close();
    return out;
  }
  if ('VideoDecoder' in window) {
    const media = await openWithCodecs(file).catch(() => null);
    if (media) return media;
  }
  return openWithElement(file);
}

async function openWithCodecs(file) {
  const { Input, BlobSource, ALL_FORMATS } = await mediabunny();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) { input.dispose(); return null; }
  const t0 = await track.getFirstTimestamp();
  const dur = (await track.computeDuration()) - t0;
  if (!(dur > 0)) { input.dispose(); return null; }
  const tags = await input.getMetadataTags().catch(() => ({}));
  // Cameras without a clock write 1904 or 1970.
  const when = [tags.date, tags.creationTime].find((d) => d?.getFullYear?.() > 1990);
  // Frames per second: a hundred packets are enough to know.
  const fps = await track.computePacketStats(100).then((p) => p.averagePacketRate).catch(() => 30);
  return {
    kind: 'video', engine: 'codecs', file, input, track, t0, dur,
    audio: await input.getPrimaryAudioTrack(),
    w: await track.getDisplayWidth(), h: await track.getDisplayHeight(),
    fps: fps > 1 && fps < 500 ? fps : 30,
    hdr: await track.hasHighDynamicRange().catch(() => false),
    date: when ? +when : file.lastModified, dateFrom: when ? 'inside' : 'file',
  };
}

async function openWithElement(file) {
  const url = URL.createObjectURL(file);
  const v = await loadVideo(url);
  let dur = v.duration;
  if (!Number.isFinite(dur)) {
    // Recordings made by a browser do not state their length: seek to the end to find it.
    v.currentTime = 1e7;
    await once(v, 'seeked', 8000).catch(() => {});
    dur = Number.isFinite(v.duration) ? v.duration : v.currentTime;
  }
  const out = { kind: 'video', engine: 'element', file, url, dur, w: v.videoWidth, h: v.videoHeight, fps: 30, date: file.lastModified, dateFrom: 'file', audio: true };
  closeVideo(v);
  if (!(dur > 0) || !out.w) { URL.revokeObjectURL(url); throw new Error('unreadable'); }
  return out;
}

export function closeMedia(m) {
  m.input?.dispose();
  if (m.url) URL.revokeObjectURL(m.url);
}

function once(el, type, ms = 15000) {
  return new Promise((ok, no) => {
    const done = () => { clean(); ok(); };
    const fail = () => { clean(); no(new Error('media error')); };
    const timer = setTimeout(fail, ms);
    const clean = () => { clearTimeout(timer); el.removeEventListener(type, done); el.removeEventListener('error', fail); };
    el.addEventListener(type, done);
    el.addEventListener('error', fail);
  });
}

async function loadVideo(url) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.className = 'offscreen';
  document.body.append(v); // iOS decodes frames only for elements in the page
  v.src = url;
  try { await once(v, 'loadeddata'); } catch (e) { closeVideo(v); throw e; }
  return v;
}

function closeVideo(v) {
  v.pause();
  v.removeAttribute('src');
  v.load();
  v.remove();
}

// ---------- frames ----------

/** Frames of a video in increasing time: `await at(t)` gives something drawable. */
export function openFrames(media, { width, height, live = false } = {}) {
  return media.engine === 'codecs' ? new CodecFrames(media, width, height) : new ElementFrames(media, live);
}

/** Runs the requests to one source one at a time: preloading and drawing may ask together. */
class Queue {
  at(t) {
    const r = (this.tail ?? Promise.resolve()).catch(() => {}).then(() => (this.closed ? null : this.read(t)));
    this.tail = r;
    return r;
  }

  async close() {
    this.closed = true;
    await this.tail?.catch(() => {});
    await this.free();
  }
}

/**
 * Instants of a long clip to look at, about one every `step` seconds: on key frames where there are
 * any close by, because those are read without decoding the frames before them.
 */
export async function lookTimes(media, from, to, step) {
  const keys = [];
  if (media.engine === 'codecs') {
    try {
      const { EncodedPacketSink } = await mediabunny();
      const sink = new EncodedPacketSink(media.track);
      const opt = { metadataOnly: true };
      for (let p = await sink.getKeyPacket(media.t0 + from, opt); p && p.timestamp - media.t0 < to; p = await sink.getNextKeyPacket(p, opt)) keys.push(p.timestamp - media.t0);
    } catch { /* regular intervals will do */ }
  }
  const out = [];
  let k = 0;
  for (let t = from; t < to; t = out.at(-1) + step) {
    while (k + 1 < keys.length && Math.abs(keys[k + 1] - t) <= Math.abs(keys[k] - t)) k++;
    const near = keys[k];
    out.push(near !== undefined && Math.abs(near - t) < step * 0.5 && near >= from && !(near <= out.at(-1)) ? near : t);
  }
  return out;
}

/** Pictures at far-apart instants: [time, drawable or null]. */
export async function* glimpses(media, times, { width, height }) {
  if (media.engine === 'codecs') {
    const { CanvasSink } = await mediabunny();
    const sink = new CanvasSink(media.track, { width, height, fit: 'fill', poolSize: 2 });
    let i = 0;
    for await (const c of sink.canvasesAtTimestamps(times.map((t) => media.t0 + t + 0.0005))) yield [times[i++], c?.canvas ?? null];
    return;
  }
  const f = new ElementFrames(media, false);
  try { for (const t of times) yield [t, await f.at(t)]; } finally { await f.close(); }
}

class CodecFrames extends Queue {
  constructor(media, width, height) {
    super();
    this.m = media;
    this.w = width;
    this.h = height;
    this.cur = this.next = this.it = null;
  }

  async read(t) {
    if (!this.sink) {
      const { CanvasSink } = await mediabunny();
      this.sink = new CanvasSink(this.m.track, { width: this.w, height: this.h, fit: 'fill', poolSize: 3 });
    }
    const T = this.m.t0 + clamp(t, 0, this.m.dur);
    if (!this.it || (this.cur && T < this.cur.timestamp - 0.001) || (this.cur && T > this.cur.timestamp + 1.5)) {
      await this.it?.return();
      this.it = this.sink.canvases(T);
      this.cur = null;
      this.next = await this.pull();
    }
    while (this.next && (!this.cur || this.next.timestamp <= T + 0.002)) {
      this.cur = this.next;
      this.next = await this.pull();
    }
    return this.cur?.canvas ?? null;
  }

  async pull() {
    if (this.closed) return null;
    const r = await this.it.next();
    return r.done ? null : r.value;
  }

  async free() {
    await this.it?.return().catch(() => {});
    this.it = this.cur = this.next = null;
  }
}

class ElementFrames extends Queue {
  constructor(media, live) { super(); this.m = media; this.live = live; }

  async read(t) {
    this.v ??= await loadVideo(this.m.url);
    const v = this.v;
    const T = clamp(t, 0, Math.max(0, this.m.dur - 0.04));
    if (this.live && this.playing) {
      if (Math.abs(v.currentTime - T) > 0.35 && !v.ended) v.currentTime = T;
      return v;
    }
    if (Math.abs(v.currentTime - T) > 0.004 || v.readyState < 2) {
      v.currentTime = T;
      await once(v, 'seeked', 6000).catch(() => {});
    }
    return v;
  }

  /** In real time the element plays by itself. */
  async play(rate = 1) {
    if (!this.live || this.playing || !this.v) return;
    this.playing = true;
    this.v.playbackRate = rate;
    await this.v.play().catch(() => { this.playing = false; });
  }

  pause() { this.playing = false; this.v?.pause(); }

  async free() { if (this.v) closeVideo(this.v); this.v = null; }
}

// ---------- sound ----------

let decodeCtx;
const audioCtx = () => (decodeCtx ??= new OfflineAudioContext(2, 48, 48000));

/** Whole sound track of a clip through decodeAudioData, for browsers without AudioDecoder. */
async function wholeAudio(m) {
  if (m.whole !== undefined) return m.whole;
  m.whole = null;
  try {
    let bytes = null;
    if (m.input && m.audio) {
      // Copy just the audio into a small file, instead of loading the whole video in memory.
      const { Conversion, Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget } = await mediabunny();
      const webm = ['opus', 'vorbis'].includes(await m.audio.getCodec());
      const output = new Output({ format: webm ? new WebMOutputFormat() : new Mp4OutputFormat(), target: new BufferTarget() });
      const conv = await Conversion.init({ input: m.input, output, video: { discard: true }, showWarnings: false });
      if (conv.isValid) { await conv.execute(); bytes = output.target.buffer; }
    }
    if (!bytes && m.file.size < 200e6) bytes = await m.file.arrayBuffer();
    if (bytes) m.whole = await audioCtx().decodeAudioData(bytes);
  } catch { m.whole = null; }
  return m.whole;
}

const PIECE = 60;
/**
 * The same for clips too long to be decoded whole: a minute at a time, two at most in memory.
 * Each piece starts a little early, because a decoder needs a moment to settle.
 */
async function pieceOfAudio(m, k) {
  m.pieces ??= new Map();
  if (!m.pieces.has(k)) {
    if (m.pieces.size > 1) m.pieces.delete(m.pieces.keys().next().value);
    m.pieces.set(k, (async () => {
      const { Conversion, Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, EncodedPacketSink } = await mediabunny();
      const webm = ['opus', 'vorbis'].includes(await m.audio.getCodec());
      const output = new Output({ format: webm ? new WebMOutputFormat() : new Mp4OutputFormat(), target: new BufferTarget() });
      const start = Math.max(0, k * PIECE - 0.5);
      // Packets are copied whole, so the piece really starts with the packet that contains `start`.
      const packet = await new EncodedPacketSink(m.audio).getPacket(m.t0 + start, { metadataOnly: true });
      const from = packet ? packet.timestamp - m.t0 : start;
      const conv = await Conversion.init({ input: m.input, output, video: { discard: true }, trim: { start: Math.max(0, m.t0 + from), end: m.t0 + Math.min(m.dur, (k + 1) * PIECE + 0.2) }, showWarnings: false });
      if (!conv.isValid) return null;
      await conv.execute();
      return { from, buffer: await audioCtx().decodeAudioData(output.target.buffer) };
    })().catch(() => null));
  }
  return m.pieces.get(k);
}

async function longSound(m, start, dur) {
  let left = null;
  let right;
  let rate;
  let last = 0;
  for (let k = Math.floor(start / PIECE); k * PIECE < start + dur; k++) {
    const p = await pieceOfAudio(m, k);
    if (!p) continue;
    const b = p.buffer;
    if (!left) { rate = b.sampleRate; left = new Float32Array(Math.round(dur * rate)); right = new Float32Array(left.length); }
    const a = Math.max(start, k * PIECE);
    const n = Math.round((Math.min(start + dur, (k + 1) * PIECE) - a) * rate);
    const i = Math.round((a - p.from) * rate);
    const at = Math.round((a - start) * rate);
    last = Math.max(last, Math.min(left.length, at + Math.max(0, Math.min(n, b.length - i))));
    left.set(b.getChannelData(0).subarray(i, i + n).subarray(0, left.length - at), at);
    right.set(b.getChannelData(b.numberOfChannels > 1 ? 1 : 0).subarray(i, i + n).subarray(0, left.length - at), at);
  }
  return left && last ? { left, right, rate, first: 0, last } : null;
}

async function canStream(m) {
  if (m.engine !== 'codecs' || !m.audio) return false;
  m.streamable ??= await m.audio.canDecode().catch(() => false);
  return m.streamable;
}

/**
 * Original stereo sound of [start, start+dur), or null if there is none. `first` and `last` say where,
 * in samples, the track really has sound.
 */
export async function readSound(m, start, dur) {
  if (m.kind !== 'video' || !m.audio) return null;
  if (await canStream(m)) {
    const { AudioBufferSink } = await mediabunny();
    let left = null;
    let right;
    let rate;
    const a = m.t0 + start;
    let first = Infinity;
    let last = 0;
    try {
      for await (const { buffer, timestamp } of new AudioBufferSink(m.audio).buffers(a, a + dur)) {
        if (!left) {
          rate = buffer.sampleRate;
          left = new Float32Array(Math.ceil(dur * rate));
          right = new Float32Array(left.length);
        }
        const l = buffer.getChannelData(0);
        const r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
        const at = Math.round((timestamp - a) * rate);
        const from = Math.max(0, -at);
        const to = Math.min(l.length, left.length - at);
        if (to > from) { first = Math.min(first, at + from); last = Math.max(last, at + to); left.set(l.subarray(from, to), at + from); right.set(r.subarray(from, to), at + from); }
      }
    } catch { /* what was read is good */ }
    return left && last ? { left, right, rate, first, last } : null;
  }
  if (m.dur > 200 && m.engine === 'codecs') return longSound(m, start, dur);
  const w = await wholeAudio(m);
  if (!w) return null;
  const rate = w.sampleRate;
  const i = Math.round(start * rate);
  const n = Math.round(dur * rate);
  const l = w.getChannelData(0).slice(i, i + n);
  return { left: l, right: w.numberOfChannels > 1 ? w.getChannelData(1).slice(i, i + n) : l, rate };
}

/** Decode a song at 48 kHz. Very long files are cut at eight minutes to spare the phone's memory. */
export async function readSong(file) {
  const MAX = 480;
  const media = await (async () => {
    if (!('AudioDecoder' in window)) return null;
    const { Input, BlobSource, ALL_FORMATS } = await mediabunny();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const audio = await input.getPrimaryAudioTrack();
    if (!audio || !(await audio.canDecode())) { input.dispose(); return null; }
    const t0 = await audio.getFirstTimestamp();
    return { kind: 'video', engine: 'codecs', input, audio, t0, dur: (await audio.computeDuration()) - t0 };
  })().catch(() => null);
  if (media) {
    const s = await readSound(media, 0, Math.min(MAX, media.dur));
    media.input.dispose();
    if (s) return s;
  }
  const b = await audioCtx().decodeAudioData(await file.arrayBuffer());
  const n = Math.min(b.length, MAX * b.sampleRate);
  const left = b.getChannelData(0).slice(0, n);
  return { left, right: b.numberOfChannels > 1 ? b.getChannelData(1).slice(0, n) : left, rate: b.sampleRate };
}

// ---------- photo date ----------

/** Shooting date from the EXIF block of a JPEG, or null. */
export async function exifDate(file) {
  try {
    const v = new DataView(await file.slice(0, 131072).arrayBuffer());
    if (v.getUint16(0) !== 0xffd8) return null;
    let p = 2;
    while (p + 4 < v.byteLength) {
      const marker = v.getUint16(p);
      const size = v.getUint16(p + 2);
      if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) {
        const base = p + 10;
        const le = v.getUint16(base) === 0x4949;
        const u16 = (o) => v.getUint16(o, le);
        const u32 = (o) => v.getUint32(o, le);
        const find = (dir, tag) => {
          const n = u16(dir);
          for (let i = 0; i < n; i++) if (u16(dir + 2 + i * 12) === tag) return dir + 2 + i * 12;
          return 0;
        };
        const ifd = base + u32(base + 4);
        const sub = find(ifd, 0x8769);
        const e = (sub && find(base + u32(sub + 8), 0x9003)) || find(ifd, 0x0132);
        if (!e) return null;
        let s = '';
        for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(base + u32(e + 8) + i));
        const d = new Date(s.replace(/^(\d+):(\d+):(\d+) /, '$1-$2-$3T'));
        return Number.isNaN(+d) || d.getFullYear() < 1990 ? null : +d;
      }
      if ((marker & 0xff00) !== 0xff00) return null;
      p += 2 + size;
    }
  } catch { /* not a readable EXIF block */ }
  return null;
}
