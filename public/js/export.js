// Turns the montage into a real video file, on the device.
//   1. WebCodecs -> MP4 (H.264 + AAC); if the browser has no H.264 encoder, WebM (VP9/VP8 + Opus).
//   2. No WebCodecs: MediaRecorder records the preview in real time.
import { mediabunny } from './media.js';
import { Renderer } from './render.js';
import { Player } from './player.js';
import { Cancelled } from './util.js';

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
        const native = await M.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 160000 }).catch(() => false);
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

const bitrate = (W, H) => Math.round(Math.max(2.5e6, W * H * FPS * 0.15));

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
  if (caps.audio === 'aac' && !caps.nativeAudio) {
    const { registerAacEncoder } = await import('../vendor/mediabunny-aac-encoder.min.mjs');
    if (!encode.registered) { registerAacEncoder(); encode.registered = true; }
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d', { alpha: false });
  const target = new M.BufferTarget();
  const output = new M.Output({
    format: caps.ext === 'mp4' ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(),
    target,
  });
  const video = new M.CanvasSource(canvas, { codec: caps.video, bitrate: bitrate(W, H), keyFrameInterval: 2 });
  const audio = new M.AudioBufferSource({ codec: caps.audio, bitrate: 160000 });
  output.addVideoTrack(video, { frameRate: FPS });
  output.addAudioTrack(audio);
  if (title) output.setMetadataTags({ title });
  const renderer = new Renderer({ ...scene, W, H, live: false });
  const total = Math.round(scene.plan.duration * FPS);
  const rate = sound.rate;
  let sent = 0;
  const sendAudio = async (upTo) => {
    const end = Math.min(sound.left.length, Math.round(upTo * rate));
    while (sent < end) {
      const n = Math.min(rate, end - sent);
      const buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: rate });
      buf.copyToChannel(sound.left.subarray(sent, sent + n), 0);
      buf.copyToChannel(sound.right.subarray(sent, sent + n), 1);
      await audio.add(buf);
      sent += n;
    }
  };
  try {
    await output.start();
    const t0 = performance.now();
    for (let f = 0; f < total; f++) {
      if (signal?.aborted) throw new Cancelled();
      const t = f / FPS;
      if (f % 10 === 0) await renderer.tidy(t, 0);
      await renderer.draw(ctx, t);
      await video.add(t, 1 / FPS);
      if (f % FPS === 0) await sendAudio(t + 1);
      if (f % 3 === 0) {
        const p = (f + 1) / total;
        onProgress(p * 0.98, f > 15 ? ((performance.now() - t0) / 1000) * (1 / p - 1) : null);
        await new Promise((r) => setTimeout(r));
      }
    }
    await sendAudio(total / FPS);
    await output.finalize();
    onProgress(1, 0);
    return { blob: new Blob([target.buffer], { type: `video/${caps.ext}` }), ext: caps.ext, way: 'encode', W, H };
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    await renderer.close();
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
