// Turns the montage into a real video file, on the device.
//   1. WebCodecs -> MP4 (H.264 + AAC); if the browser has no H.264 encoder, WebM (VP9/VP8 + Opus).
//   2. No WebCodecs: MediaRecorder records the preview in real time.
import { mediabunny } from './media.js';
import { Renderer } from './render.js';
import { Player } from './player.js';
import { Cancelled } from './util.js';
import { FileParts } from './parts.js';

const FPS = 30;
const RECORD_TYPES = [
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus', 'video/webm',
];

/** What this browser can do: {way: 'encode'|'record'|null, ext, video, audio}. */
export async function capabilities(W = 1080, H = 1920) {
  if ('VideoEncoder' in window) {
    try {
      const M = await mediabunny();
      const opt = { width: W, height: H, bitrate: bitrate(W, H) };
      if (await M.canEncodeVideo('avc', opt)) {
        const native = await nativeAac(M);
        return { way: 'encode', ext: 'mp4', video: 'avc', audio: 'aac', nativeAudio: native };
      }
      const video = await M.getFirstEncodableVideoCodec(['vp9', 'vp8'], opt);
      if (video && 'AudioEncoder' in window && (await M.canEncodeAudio('opus'))) return { way: 'encode', ext: 'webm', video, audio: 'opus', nativeAudio: true };
    } catch { /* go on with the recorder */ }
  }
  if ('MediaRecorder' in window && HTMLCanvasElement.prototype.captureStream) {
    const mime = RECORD_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    if (mime) return { way: 'record', ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm', mime };
  }
  return { way: null };
}

export const bitrate = (W, H) => Math.round(Math.max(2.5e6, W * H * FPS * 0.15));

const nativeAac = (M) => M.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 160000 }).catch(() => false);

async function useBundledAac() {
  if (useBundledAac.done) return;
  const { registerAacEncoder } = await import('../vendor/mediabunny-aac-encoder.min.mjs');
  registerAacEncoder();
  useBundledAac.done = true;
}

async function keepAwake() {
  let lock = null;
  let on = true;
  const ask = async () => {
    if (on && !document.hidden) lock = await navigator.wakeLock?.request('screen').catch(() => null);
  };
  document.addEventListener('visibilitychange', ask);
  await ask();
  return () => { on = false; document.removeEventListener('visibilitychange', ask); lock?.release().catch(() => {}); };
}

/**
 * @param {object} o scene (for Renderer), sound, W, H, title, signal, onProgress(0-1, secondsLeft)
 * @returns {Promise<{blob:Blob, ext:string, way:string, W:number, H:number}>}
 */
export async function exportFilm(o) {
  const release = await keepAwake();
  try {
    let caps = await capabilities(o.W, o.H);
    if (!caps.way) throw new Error('unsupported');
    if (caps.way === 'encode') {
      try {
        return await encode(o, caps);
      } catch (e) {
        if (o.signal?.aborted) throw new Cancelled();
        // Some phones declare a size they cannot really encode: try once more, smaller.
        const k = 720 / Math.min(o.W, o.H);
        if (k >= 1 || e.name === 'QuotaExceededError') throw e;
        const even = (x) => Math.round((x * k) / 2) * 2;
        const small = { ...o, W: even(o.W), H: even(o.H) };
        caps = await capabilities(small.W, small.H);
        if (caps.way === 'encode') return await encode(small, caps);
      }
    }
    if (caps.way === 'record') return await record(o, caps);
    throw new Error('unsupported');
  } finally {
    release();
  }
}

async function encode({ scene, sound, W, H, title, signal, onProgress = () => {} }, caps) {
  const M = await mediabunny();
  if (caps.audio === 'aac' && !caps.nativeAudio) await useBundledAac();
  const fps = scene.plan.fps ?? FPS;
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d', { alpha: false });
  const total = Math.round(scene.plan.duration * fps);
  // The file is written a few megabytes at a time, never held in memory whole.
  const parts = new FileParts();
  const output = new M.Output({
    format: caps.ext === 'mp4' ? new M.Mp4OutputFormat({ fastStart: 'reserve' }) : new M.WebMOutputFormat(),
    target: new M.StreamTarget(parts.writable, { chunked: true, chunkSize: 4 << 20 }),
  });
  const video = new M.CanvasSource(canvas, { codec: caps.video, bitrate: bitrate(W, H), keyFrameInterval: 2 });
  const audio = new M.AudioBufferSource({ codec: caps.audio, bitrate: 160000 });
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: total + 10 });
  output.addAudioTrack(audio, { maximumPacketCount: audioPackets(scene.plan.duration) });
  if (title) output.setMetadataTags({ title });
  const renderer = new Renderer({ ...scene, W, H, live: false });
  const sendAudio = audioSender(sound, audio);
  try {
    await output.start();
    const t0 = performance.now();
    for (let f = 0; f < total; f++) {
      if (signal?.aborted) throw new Cancelled();
      const t = f / fps;
      if (f % 10 === 0) await renderer.tidy(t, 0);
      await renderer.draw(ctx, t);
      await video.add(t, 1 / fps);
      if (f % fps === 0) await sendAudio(t + 1);
      if (f % 3 === 0) {
        const p = (f + 1) / total;
        onProgress(p * 0.98, f > 15 ? ((performance.now() - t0) / 1000) * (1 / p - 1) : null);
        await new Promise((r) => setTimeout(r));
      }
    }
    await sendAudio(total / fps);
    await output.finalize();
    onProgress(1, 0);
    return { blob: parts.blob(`video/${caps.ext}`), ext: caps.ext, way: 'encode', W, H };
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    await renderer.close();
  }
}

/** Generous count of audio packets, to reserve room for their index. */
const audioPackets = (sec) => Math.ceil((sec * 48000) / 1024 * 1.1) + 100;

/** Feeds the encoder with the soundtrack up to a given second. */
function audioSender(sound, audio) {
  const { rate } = sound;
  let sent = 0;
  const add = async (left, right) => {
    const buf = new AudioBuffer({ length: left.length, numberOfChannels: 2, sampleRate: rate });
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    await audio.add(buf);
    sent += left.length;
  };
  return async (upTo) => {
    const end = Math.min(Math.round(upTo * rate), sound.length ?? sound.left.length);
    while (sent < end) {
      let part = sound;
      let from = sent;
      if (sound.block) {
        part = await sound.block(Math.floor(sent / (sound.size * rate)));
        from = sent % (sound.size * rate);
      }
      const n = Math.min(rate, end - sent, part.left.length - from);
      if (n <= 0) break;
      await add(part.left.subarray(from, from + n), part.right.subarray(from, from + n));
    }
  };
}

/**
 * Can these passages be joined by copying the pictures as they are? Only whole files from the same
 * camera, one after the other: same codec, same settings, same size and rotation.
 */
export async function canCopy(plan, items) {
  if (plan.mode !== 'merge' || !plan.segs.length || !('AudioEncoder' in window || 'WebAssembly' in window)) return false;
  let first = null;
  for (const s of plan.segs) {
    const item = items.get(s.item);
    const { media } = item;
    if (s.kind !== 'video' || media.engine !== 'codecs' || s.src > 0.001 || s.src + s.dur < item.dur - 0.05) return false;
    const c = await media.track.getDecoderConfig();
    const codec = await media.track.getCodec();
    if (!['avc', 'hevc'].includes(codec) || !c?.description) return false;
    const d = c.description;
    const bytes = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
    const mark = JSON.stringify([codec, c.codec, c.codedWidth, c.codedHeight, await media.track.getRotation(), item.w, item.h, [...bytes]]);
    first ??= mark;
    if (mark !== first) return false;
  }
  return true;
}

/** Joins whole files without touching the pictures; only the sound is made again. */
export async function copyFilm({ scene, sound, title, signal, onProgress = () => {} }) {
  const M = await mediabunny();
  const release = await keepAwake();
  const { plan, items } = scene;
  if (!(await nativeAac(M))) await useBundledAac();
  const parts = new FileParts();
  const sources = plan.segs.map((s) => items.get(s.item).media);
  let count = 0;
  for (const m of sources) count += Math.ceil(m.dur * m.fps * 1.3) + 100;
  const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'reserve' }), target: new M.StreamTarget(parts.writable, { chunked: true, chunkSize: 4 << 20 }) });
  const video = new M.EncodedVideoPacketSource(await sources[0].track.getCodec());
  const audio = new M.AudioBufferSource({ codec: 'aac', bitrate: 160000 });
  output.addVideoTrack(video, { rotation: await sources[0].track.getRotation(), maximumPacketCount: count });
  output.addAudioTrack(audio, { maximumPacketCount: audioPackets(plan.duration) });
  if (title) output.setMetadataTags({ title });
  const sendAudio = audioSender(sound, audio);
  try {
    await output.start();
    const t0 = performance.now();
    const meta = { decoderConfig: await sources[0].track.getDecoderConfig() };
    let n = 0;
    for (const [i, s] of plan.segs.entries()) {
      const m = sources[i];
      for await (const p of new M.EncodedPacketSink(m.track).packets()) {
        if (signal?.aborted) throw new Cancelled();
        const t = s.start + p.timestamp - m.t0;
        await video.add(new M.EncodedPacket(p.data, p.type, Math.max(0, t), p.duration), n ? undefined : meta);
        if (n++ % 30 === 0) {
          await sendAudio(t + 1);
          const done = Math.max(0.001, t / plan.duration);
          onProgress(Math.min(0.98, done * 0.98), n > 30 ? ((performance.now() - t0) / 1000) * (1 / done - 1) : null);
          await new Promise((r) => setTimeout(r));
        }
      }
    }
    await sendAudio(plan.duration);
    await output.finalize();
    onProgress(1, 0);
    return { blob: parts.blob('video/mp4'), ext: 'mp4', way: 'copy', W: items.get(plan.segs[0].item).w, H: items.get(plan.segs[0].item).h };
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    release();
  }
}

async function record({ scene, sound, W, H, signal, onProgress = () => {} }, caps) {
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const player = new Player(canvas, { onTime: (t) => onProgress((t / scene.plan.duration) * 0.98, scene.plan.duration - t) });
  let rec;
  try {
    await player.load(scene, W, H);
    player.setSound(sound);
    player.ac = new AudioContext();
    player.dest = player.ac.createMediaStreamDestination();
    const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...player.dest.stream.getAudioTracks()]);
    rec = new MediaRecorder(stream, { mimeType: caps.mime, videoBitsPerSecond: bitrate(W, H), audioBitsPerSecond: 160000 });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise((ok, no) => { rec.onstop = ok; rec.onerror = () => no(new Error('recorder')); });
    const ended = new Promise((ok, no) => {
      player.onEnd = ok;
      signal?.addEventListener('abort', () => { player.pause(); no(new Cancelled()); });
    });
    player.onState = (on) => { if (on && rec.state === 'inactive') rec.start(1000); };
    player.play().catch(() => {});
    await ended;
    rec.stop();
    await stopped;
    let blob = new Blob(parts, { type: caps.mime.split(';')[0] });
    // Recorders leave out the length, and then the seek bar does not work: rewrite the container.
    blob = await rewrap(blob, caps.ext).catch(() => blob);
    onProgress(1, 0);
    return { blob, ext: caps.ext, way: 'record', W, H };
  } finally {
    if (rec && rec.state !== 'inactive') rec.stop();
    await player.close();
    await player.ac?.close();
  }
}

async function rewrap(blob, ext) {
  const M = await mediabunny();
  const input = new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS });
  const output = new M.Output({ format: ext === 'mp4' ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(), target: new M.BufferTarget() });
  const conv = await M.Conversion.init({ input, output, showWarnings: false });
  if (!conv.isValid || conv.discardedTracks.length) throw new Error('copy');
  await conv.execute();
  input.dispose();
  return new Blob([output.target.buffer], { type: `video/${ext}` });
}
