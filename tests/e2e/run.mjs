// End-to-end tests in a real browser: import media, make a montage, export it, check the file.
//   node tests/e2e/run.mjs                 all scenarios, in parallel
//   node tests/e2e/run.mjs full webm       only some
//   BASE=https://zaczac.pages.dev/ node tests/e2e/run.mjs full     against a deployed copy
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { serve } from '../../scripts/serve.mjs';
import { framing } from '../../public/js/render.js';
import { analyzeBeats } from '../../public/js/beat.js';
import { shaved, checkMerge, mergePlan, MERGE } from './merge.mjs';
import { open, analysed, montage, save, probe, frame, sheet, media, out, ALL } from './lib.mjs';

const asBuffer = (name, mimeType) => ({ name, mimeType, buffer: readFileSync(media(name)) });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} instead of ${b}`);
const plan = (page) => page.evaluate(() => ({
  segs: window.zaczac.project.plan.segs, duration: window.zaczac.project.plan.duration,
  rejected: window.zaczac.project.plan.rejected,
  items: Object.fromEntries(window.zaczac.project.items.map((i) => [i.id, { name: i.media.file.name, w: i.w, h: i.h, dur: i.dur, kind: i.kind }])),
}));
const pick = (page, group, v) => page.click(`#${group} [data-v="${v}"]`);
const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

/**
 * Compare the middle of every moment with the original file, cropped the way the app says.
 * This catches wrong clips, wrong times, wrong rotation and anything drawn on top.
 */
function checkContent(file, p, W, H) {
  const w = Math.round(W / 8);
  const h = Math.round(H / 8);
  const expected = p.segs.map((s) => {
    const it = p.items[s.item];
    const r = framing(it.w, it.h, W, H, { fx: s.fx, fy: s.fy, fill: 'crop' });
    const t = s.src + (s.dur / 2) * s.speed;
    return execFileSync('ffmpeg', ['-v', 'error', ...(it.kind === 'video' ? ['-ss', String(t)] : []), '-i', media(it.name), '-frames:v', '1',
      '-vf', `crop=${Math.round(r.sw)}:${Math.round(r.sh)}:${Math.round(r.sx)}:${Math.round(r.sy)}:exact=1,scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  });
  p.segs.forEach((s, i) => {
    const got = frame(file, s.start + s.dur / 2, w, h);
    const d = expected.map((e) => diff(got, e));
    const limit = s.kind === 'photo' ? 42 : 24; // photos are slowly zooming
    assert.ok(d[i] < limit, `moment ${i} (${p.items[s.item].name} at ${s.src.toFixed(2)}) differs from its source: ${d[i].toFixed(1)}`);
    const best = d.indexOf(Math.min(...d));
    assert.ok(p.segs[best].item === s.item, `moment ${i} looks like moment ${best}`);
  });
}

const scenarios = {
  /** The normal path, with edits, preview and an H.264 + AAC file. */
  async full(url) {
    const { browser, page } = await open(`${url}#test`);
    try {
      page.foreign.length = 0;
      await page.setInputFiles('#files', ALL);
      await analysed(page, ALL.length);
      await pick(page, 'styles', 'story');
      await pick(page, 'lengths', 15);
      await montage(page);
      let p = await plan(page);
      const why = Object.fromEntries(p.rejected.map((r) => [p.items[r.id].name, r.why]));
      assert.deepEqual(Object.keys(why).sort(), ['d-dark.mp4', 'p3-blurred.jpg', 'p4-duplicate.jpg'].map((x) => (x.startsWith('p4') && why['p2.jpg'] ? 'p2.jpg' : x)).sort());
      const order = p.segs.map((s) => p.items[s.item].name);
      assert.equal(order[0], 'p5-exif-rotated.jpg', `oldest first (EXIF date): ${order}`);
      for (const s of p.segs) {
        const name = p.items[s.item].name;
        if (name.startsWith('a-')) assert.ok(s.src > 2.6 && s.src + s.dur < 7.4, `in focus: ${s.src}+${s.dur}`);
        if (name.startsWith('c-')) assert.ok(!(s.src < 3.9 && s.src + s.dur > 4.1), `crosses the cut: ${s.src}+${s.dur}`);
      }
      // Preview: it runs, follows the clock and shows something.
      await page.click('#play');
      await page.waitForFunction(() => window.zaczac.player.t > 1.2, null, { timeout: 15000 });
      await page.click('#play');
      const lit = await page.evaluate(() => { const c = document.querySelector('#view'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 400) s += d[i]; return s; });
      assert.ok(lit > 1000, 'preview is not black');
      // Edits
      const n = p.segs.length;
      const act = async (a) => { await page.click(`[data-act=${a}]`); await page.waitForTimeout(150); };
      await page.click('#strip button:nth-child(2)');
      await act('right');
      assert.equal((await plan(page)).segs[2].item, p.segs[1].item, 'moved later');
      await act('shorter');
      assert.ok((await plan(page)).duration < p.duration, 'shorter');
      await act('longer');
      await act('remove');
      assert.equal((await plan(page)).segs.length, n - 1);
      await act('replace');
      await page.click('#alts .tile');
      await page.waitForTimeout(300);
      for (let k = 0; k < 5; k++) { await page.click('#undo'); await page.waitForTimeout(100); }
      assert.deepEqual((await plan(page)).segs.map((s) => s.id), p.segs.map((s) => s.id), 'undo returns to the start');
      await page.click('#again');
      await page.waitForTimeout(400);
      const p2 = await plan(page);
      assert.notDeepEqual(p2.segs.map((s) => [s.item, s.src]), p.segs.map((s) => [s.item, s.src]), 'another version');
      // Full-frame crop and natural colours, so the file can be compared with the originals.
      await page.click('#lookbtn');
      await pick(page, 'fills', 'crop');
      await page.click('#d-look [data-close]');
      p = await plan(page);
      const { file, seconds } = await save(page, 'full', { quality: 720 });
      const f = probe(file);
      assert.deepEqual([f.v.codec_name, f.v.width, f.v.height, f.a.codec_name, f.a.channels], ['h264', 720, 1280, 'aac', 2]);
      near(f.duration, p.duration, 0.15, 'length');
      near(+f.v.nb_read_frames, p.duration * 30, 2, 'frames');
      assert.ok(f.mean > -32 && f.max <= 0, `sound level ${f.mean}`);
      checkContent(file, p, 720, 1280);
      // The film ends with its last moment fading out: no end card.
      assert.ok(diff(frame(file, p.duration - 0.04), Buffer.alloc(90 * 160 * 3)) < 14, 'fades to black');
      sheet(file, out('full.png'), 24, 8, p.duration);
      assert.deepEqual(page.foreign, [], 'nothing is sent anywhere');
      return `${p.segs.length} moments, ${f.duration.toFixed(1)} s made in ${seconds.toFixed(0)} s`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** A song of the user: cuts must fall on its beats, measured in the exported file. */
  async song(url) {
    const { browser, page } = await open(`${url}#test`, { width: 1280, height: 800 });
    try {
      await page.setInputFiles('#files', ['a-focus-middle.mp4', 'b-phone-portrait.mov', 'p1.jpg', 'p2.jpg', 'e-small.webm'].map(media));
      await analysed(page, 5);
      await pick(page, 'styles', 'party');
      await pick(page, 'lengths', 15);
      await pick(page, 'formats', '16:9');
      await page.click('#music1');
      await page.setInputFiles('#songfile', media('song-100bpm.mp3'));
      await page.waitForSelector('.track.on [data-v=song]', { timeout: 15000 });
      const bpm = await page.evaluate(() => window.zaczac.project.song.bpm);
      near(bpm, 100, 1.5, 'bpm');
      await page.fill('#mix', '100');
      await page.click('#d-music [data-close]');
      await montage(page);
      const p = await plan(page);
      const { file } = await save(page, 'song', { quality: 720 });
      const f = probe(file);
      assert.deepEqual([f.v.width, f.v.height], [1280, 720]);
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '22050', '-f', 'f32le', '-'], { maxBuffer: 1e8 });
      const { beats } = analyzeBeats([new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length))], 22050);
      const on = p.segs.slice(1).filter((s) => beats.some((b) => Math.abs(b - s.start) < 0.07)).length;
      assert.ok(on >= (p.segs.length - 1) * 0.9, `${on} cuts of ${p.segs.length - 1} on the beat`);
      sheet(file, out('song.png'), 24, 6, p.duration);
      return `${on}/${p.segs.length - 1} cuts on the beat of the exported song`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** Like Safari before 26: video codecs but no audio codecs. AAC comes from the bundled encoder. */
  async noaudiocodecs(url) {
    const { browser, page } = await open(`${url}#test`, { without: ['AudioDecoder', 'AudioEncoder'] });
    try {
      await page.setInputFiles('#files', ['b-phone-portrait.mov', 'e-small.webm'].map(media));
      await analysed(page, 2);
      await pick(page, 'lengths', 15);
      await pick(page, 'formats', '1:1');
      await page.click('#music1');
      await pick(page, 'tracks', 'none');
      await page.click('#d-music [data-close]');
      await montage(page);
      const p = await plan(page);
      const { file } = await save(page, 'noaudiocodecs', { quality: 720 });
      const f = probe(file);
      assert.deepEqual([f.v.codec_name, f.v.width, f.v.height, f.a.codec_name], ['h264', 720, 720, 'aac']);
      near(f.duration, p.duration, 0.15, 'length');
      assert.ok(f.mean > -30, `original sound is there: ${f.mean}`);
      return `original sound at ${f.mean} dB`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** No H.264 encoder: a WebM file, and the interface says so. */
  async webm(url) {
    const { browser, page } = await open(`${url}#test`, { init: () => {
      const is = VideoEncoder.isConfigSupported.bind(VideoEncoder);
      VideoEncoder.isConfigSupported = async (c) => (/^avc/.test(c.codec) ? { supported: false, config: c } : is(c));
    } });
    try {
      await page.setInputFiles('#files', ['p1.jpg', 'p2.jpg', 'p5-exif-rotated.jpg'].map(media));
      await analysed(page, 3);
      await pick(page, 'lengths', 15);
      await pick(page, 'styles', 'party');
      await montage(page);
      const p = await plan(page);
      assert.ok(p.duration < 9, 'three photos make a short film');
      await page.click('#save');
      assert.match(await page.textContent('#enote'), /WebM/);
      await page.click('#d-export [data-close]');
      const { file } = await save(page, 'webm', { quality: 720 });
      const f = probe(file);
      assert.ok(file.endsWith('.webm') && /vp[89]/.test(f.v.codec_name) && f.a.codec_name === 'opus');
      near(f.duration, p.duration, 0.2, 'length');
      return `${f.v.codec_name} + ${f.a.codec_name}, ${f.duration.toFixed(1)} s`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** No WebCodecs at all: <video> element for reading, MediaRecorder for writing. */
  async recorder(url) {
    const { browser, page } = await open(`${url}#test`, { without: ['VideoDecoder', 'VideoEncoder', 'AudioDecoder', 'AudioEncoder'] });
    try {
      await page.setInputFiles('#files', ['b-phone-portrait.mov', 'e-small.webm', 'p1.jpg'].map(media));
      await analysed(page, 3);
      await pick(page, 'lengths', 15);
      await pick(page, 'styles', 'travel');
      await montage(page);
      const p = await plan(page);
      assert.deepEqual([p.items.f1.w, p.items.f1.h], [720, 1280], 'rotation respected');
      await page.click('#save');
      assert.match(await page.textContent('#enote'), /real time/);
      await page.click('#d-export [data-close]');
      const { file } = await save(page, 'recorder', { quality: 720 });
      const f = probe(file);
      near(f.duration, p.duration, 0.8, 'length');
      assert.ok(f.a && f.mean > -35, 'has sound');
      assert.ok(+f.v.nb_read_frames > p.duration * 4, `frames: ${f.v.nb_read_frames}`);
      sheet(file, out('recorder.png'), 16, 8, p.duration);
      return `${f.v.codec_name} + ${f.a.codec_name}, ${f.v.nb_read_frames} frames in ${f.duration.toFixed(1)} s`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** Cancel, unreadable files, a browser that cannot save, offline use, no sideways scroll. */
  async edges(url) {
    const { browser, page } = await open(`${url}#test`, { width: 360, height: 640, lang: 'it-IT' });
    try {
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'it');
      await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller), null, { timeout: 20000 });
      await page.context().setOffline(true);
      await page.reload();
      await page.setInputFiles('#files', [asBuffer('p1.jpg', 'image/jpeg'), { name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video') }, asBuffer('e-small.webm', 'video/webm')]);
      await analysed(page, 3);
      assert.equal(await page.locator('.tile.out').count(), 1);
      await page.waitForFunction(() => /broken\.mp4/.test(document.querySelector('#toast').textContent), null, { timeout: 15000 });
      const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok((await wide()) <= 0, 'setup fits');
      await montage(page);
      assert.ok((await wide()) <= 0, 'edit fits');
      await page.click('#save');
      await page.click('#create');
      await page.waitForFunction(() => parseInt(document.querySelector('#epct').textContent, 10) >= 4, null, { timeout: 40000 });
      await page.click('#ecancel');
      await page.waitForFunction(() => document.querySelector('#d-export .body').dataset.step === 'choose', null, { timeout: 15000 });
      assert.ok(await page.isHidden('#eerror'), 'cancelling is not an error');
      await page.click('#d-export [data-close]');
      await page.click('#play');
      await page.waitForFunction(() => window.zaczac.player.t > 0.5, null, { timeout: 15000 });
      page.errors = page.errors.filter((e) => !/broken|ERR_INTERNET_DISCONNECTED/.test(e));
      return 'offline, broken file, cancel, 360 px';
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** Several files of all kinds, one of over four minutes, joined into one film. */
  async merge(url) {
    const { browser, page } = await open(`${url}#test`, { width: 380, height: 800, lang: 'it-IT' });
    try {
      page.foreign.length = 0;
      await page.setInputFiles('#files', MERGE);
      await analysed(page, MERGE.length, 'merge');
      await montage(page);
      const p = await mergePlan(page);
      assert.deepEqual(p.segs.map((s) => p.items[s.item].name).filter((n, i, l) => n !== l[i - 1]).map(shaved),
        ['IMG_0107', 'IMG_0021', 'photo', 'IMG_0044', 'IMG_0002', 'IMG_0003'], 'story order, each file in one block');
      const file = (n) => p.files.find((f) => p.items[f.id].name.startsWith(n));
      const why = (n) => file(n).parts.filter((x) => x.why).map((x) => x.why).join();
      assert.deepEqual([why('IMG_0107'), why('IMG_0021'), why('IMG_0044'), why('IMG_0002'), why('IMG_0003')], ['dark', 'shaky', '', 'still', 'dark']);
      assert.deepEqual([file('copy').why, file('IMG_0090').why], ['duplicate', 'dark']);
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'fits');
      await page.click('#play');
      await page.waitForFunction(() => window.zaczac.player.t > 1.2, null, { timeout: 20000 });
      assert.ok(await page.evaluate(async () => { const b = await window.zaczac.project.sound.block(0); return b.rate === 48000 && window.zaczac.player.nodes.size > 0; }), 'the preview has sound');
      await page.click('#play');
      const { file: f, seconds } = await save(page, 'merge', { quality: 720, timeout: 560000 });
      const r = checkMerge(f, p);
      assert.deepEqual(page.foreign, [], 'nothing is sent anywhere');
      return `${r}; made in ${seconds.toFixed(0)} s`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** The choices on the page of the merge: restore, remove, order, length, keep everything, undo. */
  async choices(url) {
    const { browser, page } = await open(`${url}#test`, { width: 380, height: 800 });
    try {
      const some = MERGE.filter((f) => /0107|copy|0021|0044|0002/.test(f));
      await page.setInputFiles('#files', some);
      // One button, without waiting and without choosing anything.
      await montage(page);
      const order = async () => { const p = await mergePlan(page); return p.files.map((f) => shaved(p.items[f.id].name)); };
      const time = async () => (await mergePlan(page)).duration;
      const settle = () => page.waitForTimeout(250);
      const base = await time();
      assert.deepEqual(await order(), ['IMG_0107', 'copy-of-107', 'IMG_0021', 'IMG_0044', 'IMG_0002']);
      await page.click('.card:nth-child(1) .gone .mini-act');
      await settle();
      assert.ok((await time()) > base + 1.8, 'the dark start is back');
      await page.click('#undo');
      await settle();
      assert.equal(await time(), base);
      await page.click('.card:nth-child(2) .strong');
      await settle();
      assert.ok((await time()) > base + 12, 'the duplicate is back');
      await page.click('#undo');
      await page.click('.card:nth-child(4) [data-act=up]');
      await settle();
      assert.deepEqual((await order()).slice(2, 4), ['IMG_0044', 'IMG_0021']);
      await page.click('#undo');
      await settle();
      // By dragging: the first card below the third.
      await page.evaluate(() => scrollTo(0, 0));
      const box = async (n) => page.locator(`.card:nth-child(${n})`).boundingBox();
      const g = await page.locator('.card:nth-child(1) .grip').boundingBox();
      const [one, two] = [await box(1), await box(2)];
      await page.mouse.move(g.x + 10, g.y + 20);
      await page.mouse.down();
      await page.mouse.move(g.x + 10, g.y + 20 + two.height * 0.5 + one.height * 0.5 + 25, { steps: 8 });
      await page.mouse.up();
      await settle();
      assert.deepEqual((await order()).slice(0, 2), ['copy-of-107', 'IMG_0107'], 'dragged');
      await page.click('#undo');
      await settle();
      await page.click('#keeps2 [data-v=all]');
      await settle();
      const all = await mergePlan(page);
      assert.ok(all.files.every((f) => f.on));
      near(all.duration, Object.values(all.items).reduce((n, i) => n + i.dur, 0), 1.2, 'everything, in full');
      await page.click('#keeps2 [data-v=clean]');
      await page.click('#lenbtn');
      await page.click('#mlengths2 [data-v="30"]');
      await page.click('#d-length [data-close]');
      await settle();
      const t = await time();
      assert.ok(t > 22 && t < 34, `about thirty seconds: ${t}`);
      await page.click('#music4');
      await page.click('#tracks [data-v=polaroid]');
      await page.click('#d-music [data-close]');
      await page.waitForFunction(() => window.zaczac.project.sound?.music, null, { timeout: 30000 });
      const p = await mergePlan(page);
      const { file } = await save(page, 'choices', { quality: 720, timeout: 240000 });
      return checkMerge(file, p, { music: true });
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** Files of the same camera, kept in full: the pictures are copied, not encoded again. */
  async copy(url) {
    const { browser, page } = await open(`${url}#test`);
    try {
      const two = ['same-camera-7.mp4', 'same-camera-8.mp4'].map((n) => media(`merge/${n}`));
      await page.setInputFiles('#files', two);
      await analysed(page, 2, 'merge');
      await page.click('#keeps [data-v=all]');
      await montage(page);
      const { file, seconds } = await save(page, 'copy', { quality: 'copy' });
      const f = probe(file);
      near(f.duration, 12, 0.15, 'length');
      const sum = (x) => execFileSync('ffmpeg', ['-v', 'error', '-i', x, '-map', '0:v', '-f', 'framemd5', '-']).toString().split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split(',').at(-1).trim());
      assert.deepEqual(sum(file), two.flatMap(sum), 'every picture is identical to the original');
      return `${f.v.nb_read_frames} identical pictures, in ${seconds.toFixed(1)} s`;
    } finally { this.errors = page.errors; await browser.close(); }
  },

  /** A long file in a browser without AudioDecoder (iPhones before iOS 26): sound a minute at a time. */
  async longsound(url) {
    const { browser, page } = await open(`${url}#test`, { without: ['AudioDecoder', 'AudioEncoder'] });
    try {
      await page.setInputFiles('#files', MERGE.filter((f) => /0003/.test(f)));
      await analysed(page, 1, 'merge');
      await montage(page);
      const p = await mergePlan(page);
      assert.equal(p.files[0].parts.filter((x) => x.why).length, 1);
      const { file } = await save(page, 'longsound', { quality: 720, timeout: 560000 });
      return checkMerge(file, p);
    } finally { this.errors = page.errors; await browser.close(); }
  },

  async unsupported(url) {
    const { browser, page } = await open(url, { without: ['VideoDecoder', 'VideoEncoder', 'AudioEncoder', 'MediaRecorder'] });
    try {
      await page.waitForSelector('#nosave:not([hidden])');
      return 'the page says it cannot save';
    } finally { this.errors = page.errors; await browser.close(); }
  },
};

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
const server = process.env.BASE ? { url: process.env.BASE, close() {} } : await serve();
let failed = 0;
const queue = [...names];
await Promise.all(Array.from({ length: +process.env.JOBS || 3 }, async () => {
  for (let n; (n = queue.shift());) {
    const t0 = Date.now();
    const box = {};
    try {
      const msg = await scenarios[n].call(box, server.url);
      if (box.errors?.length) throw new Error(`errors in the page: ${box.errors.join(' | ')}`);
      console.log(`ok   ${n} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${msg}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${n} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${e.message}${box.errors?.length ? `\n     page: ${box.errors.join(' | ')}` : ''}`);
    }
  }
}));
server.close();
process.exit(failed ? 1 : 0);
