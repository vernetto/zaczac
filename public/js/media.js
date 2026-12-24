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
    const out = { kind: 'photo', file, w: bmp.width, h: bmp.height, dur: 0, date: (await exifDate(file)) || file.lastModified };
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
  const when = tags.date || tags.creationTime;
  return {
    kind: 'video', engine: 'codecs', file, input, track, t0, dur,
    audio: await input.getPrimaryAudioTrack(),
    w: await track.getDisplayWidth(), h: await track.getDisplayHeight(),
    // Cameras without a clock write 1904 or 1970.
    date: when && when.getFullYear?.() > 1990 ? +when : file.lastModified,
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
  const out = { kind: 'video', engine: 'element', file, url, dur, w: v.videoWidth, h: v.videoHeight, date: file.lastModified, audio: true };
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

async function canStream(m) {
  if (m.engine !== 'codecs' || !m.audio) return false;
  m.streamable ??= await m.audio.canDecode().catch(() => false);
  return m.streamable;
}

/** Original stereo sound of [start, start+dur), or null if there is none. */
export async function readSound(m, start, dur) {
  if (m.kind !== 'video' || !m.audio) return null;
  if (await canStream(m)) {
    const { AudioBufferSink } = await mediabunny();
    let left = null;
    let right;
    let rate;
    const a = m.t0 + start;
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
        if (to > from) { left.set(l.subarray(from, to), at + from); right.set(r.subarray(from, to), at + from); }
      }
    } catch { return left ? { left, right, rate } : null; }
    return left ? { left, right, rate } : null;
  }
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
