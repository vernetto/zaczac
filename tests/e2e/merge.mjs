// Checks on an exported merge, made with ffmpeg on the file itself.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { framing } from '../../public/js/render.js';
import { media, probe, sheet } from './lib.mjs';

const dir = media('merge');
export const MERGE = existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith('same')).map((f) => `${dir}/${f}`) : [];
/** Name without extension; the photo is named after its (local) time. */
export const shaved = (n) => (/\.jpg$/.test(n) ? 'photo' : n.replace(/\.\w+$/, ''));

export const mergePlan = (page) => page.evaluate(() => {
  const { project: p } = window.zaczac;
  return { segs: p.plan.segs, files: p.plan.files, duration: p.plan.duration, fps: p.plan.fps, format: p.format, talk: p.plan.talk,
    items: Object.fromEntries(p.items.map((i) => [i.id, { name: i.name, w: i.w, h: i.h, dur: i.dur, kind: i.kind, sound: !!i.sound }])) };
});

const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 1e9 });
const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

export function checkMerge(file, p, { music = false } = {}) {
  const f = probe(file);
  const { width: W, height: H } = f.v;
  assert.ok(Math.abs(f.duration - p.duration) < 0.12, `length ${f.duration} instead of ${p.duration}`);
  assert.ok(Math.abs(+f.v.nb_read_frames - p.duration * p.fps) <= 2, `frames ${f.v.nb_read_frames}`);
  sheet(file, file.replace(/\.\w+$/, '.png'), 32, 8, p.duration);

  // Each passage shows the right file at the right instant, from its first to its last frame.
  const w = 96;
  const h = 54;
  let looked = 0;
  for (const s of p.segs) {
    const it = p.items[s.item];
    const next = p.segs[p.segs.indexOf(s) + 1];
    const src = `${dir}/${it.name}`;
    for (const x of it.kind === 'photo' ? [s.dur / 2] : [s.tdur + 0.1, s.dur / 2, s.dur - (next?.tdur ?? 0) - 0.12]) {
      const r = framing(it.w, it.h, W, H, { fx: s.fx, fy: s.fy, whole: true });
      const n = Math.round;
      const got = ff(['-ss', String(s.start + x), '-i', file, '-frames:v', '1', '-vf', `crop=${n(r.dw)}:${n(r.dh)}:${n(r.dx)}:${n(r.dy)}:exact=1,scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
      const want = ff([...(it.kind === 'photo' ? [] : ['-ss', String(Math.max(0, s.src + x))]), '-i', src, '-frames:v', '1', '-vf', `crop=${n(r.sw)}:${n(r.sh)}:${n(r.sx)}:${n(r.sy)}:exact=1,scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
      const d = diff(got, want);
      assert.ok(d < (it.kind === 'photo' ? 42 : 30), `${it.name} at ${(s.src + x).toFixed(2)} (film ${(s.start + x).toFixed(2)}) differs: ${d.toFixed(1)}`);
      looked++;
    }
  }

  // Sound.
  const R = 48000;
  const raw = ff(['-i', file, '-vn', '-ac', '1', '-ar', String(R), '-f', 'f32le', '-']);
  const pcm = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~3)));
  const db = (a, b) => { let e = 0; const i0 = Math.max(0, Math.round(a * R)); const i1 = Math.min(pcm.length, Math.round(b * R)); for (let i = i0; i < i1; i++) e += pcm[i] ** 2; return 10 * Math.log10(e / Math.max(1, i1 - i0) + 1e-12); };
  const lufs = [];
  for (const [i, s] of p.segs.entries()) {
    const it = p.items[s.item];
    if (!it.sound) continue;
    const log = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -nostats -ss "$1" -t "$2" -i "$3" -vn -af ebur128 -f null - 2>&1 | grep "I:" | tail -1', 'sh', String(s.start + s.tdur), String(Math.min(60, s.dur - s.tdur)), file]).toString();
    lufs.push(+/I:\s+(-?[\d.]+)/.exec(log)[1]);
    // At a straight cut between two sounds: background there is, but no voice cut in half, no hole.
    const next = p.segs[i + 1];
    if (next && !next.tdur && p.items[next.item].sound) {
      const j = next.start;
      assert.ok(db(j - 0.06, j + 0.06) < -30, `somebody is speaking at the join, ${j.toFixed(2)} s: ${db(j - 0.06, j + 0.06).toFixed(0)} dB`);
      for (let t = j - 0.1; t < j + 0.1; t += 0.01) assert.ok(db(t, t + 0.01) > -75, `hole in the sound at ${t.toFixed(2)} s`);
    }
  }
  if (!music) assert.ok(Math.max(...lufs) - Math.min(...lufs) < 3.5 && Math.abs(lufs.reduce((a, b) => a + b, 0) / lufs.length + 17) < 2, `loudness of the passages: ${lufs}`);
  assert.ok(f.max <= 0, `peak ${f.max}`);

  // Clip 5 flashes and beeps every ten seconds.
  const drift = [];
  // Instants at which the corner turns white, from the time written on each frame.
  const flashes = p.segs.some((x) => p.items[x.item].name.startsWith('IMG_0003')) ? whiteCorner(file) : [];
  for (const s of p.segs.filter((x) => p.items[x.item].name.startsWith('IMG_0003'))) {
    for (let k = Math.ceil((s.src + 0.5) / 10) * 10; k < s.src + s.dur - 1; k += 10) {
      const t = s.start + k - s.src;
      const seen = flashes.find((x) => Math.abs(x - t) < 0.3);
      assert.ok(seen !== undefined, `no flash near ${t.toFixed(1)} s`);
      // Onset of the beep: energy at 2500 Hz in 5 ms windows.
      let heard = null;
      for (let x = t - 0.4; x < t + 0.4 && heard === null; x += 0.0025) {
        let re = 0;
        let im = 0;
        const i0 = Math.round(x * R);
        for (let i = 0; i < 240; i++) { const a = (2 * Math.PI * 2500 * i) / R; re += pcm[i0 + i] * Math.cos(a); im += pcm[i0 + i] * Math.sin(a); }
        if (Math.hypot(re, im) / 120 > 0.12) heard = x + 0.0025;
      }
      assert.ok(heard !== null, `no beep near ${t.toFixed(1)} s`);
      drift.push(Math.round((heard - seen) * 1000));
    }
  }
  if (drift.length) assert.ok(drift.every((d) => Math.abs(d) <= 35), `sound against picture, ms: ${drift}`);
  return `${p.segs.length} passages, ${f.duration.toFixed(1)} s, ${looked} frames as in the originals, loudness ${lufs.map((x) => x.toFixed(0)).join('/')} LUFS${drift.length ? `, sound within ${Math.min(...drift)}..${Math.max(...drift)} ms of the picture in ${drift.length} points` : ''}`;
}

function whiteCorner(file) {
  const log = execFileSync('ffprobe', ['-v', 'error', '-f', 'lavfi', '-i', `movie=${file},crop=64:64:8:8,signalstats`, '-show_entries', 'frame=pts_time:frame_tags=lavfi.signalstats.YAVG', '-of', 'csv=p=0'], { maxBuffer: 1e9 }).toString();
  const all = log.trim().split('\n').map((l) => l.split(',').map(Number));
  return all.filter(([, y], i) => y > 215 && !(all[i - 1]?.[1] > 215)).map(([t]) => t);
}
