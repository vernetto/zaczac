import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const media = (n) => fileURLToPath(new URL(`../media/${n}`, import.meta.url));
export const out = (n) => { const d = fileURLToPath(new URL('../out/', import.meta.url)); mkdirSync(d, { recursive: true }); return d + n; };
export const ALL = readdirSync(media('')).filter((f) => !/^(song|merge)/.test(f)).map(media);

function browserPath() {
  if (process.env.CHROME) return process.env.CHROME;
  const root = `${homedir()}/.cache/ms-playwright/`;
  const dirs = existsSync(root) ? readdirSync(root) : [];
  for (const [prefix, rest] of [['chromium_headless_shell-', '/chrome-headless-shell-linux64/chrome-headless-shell'], ['chromium-', '/chrome-linux64/chrome']]) {
    const d = dirs.filter((x) => x.startsWith(prefix)).sort().at(-1);
    if (d && existsSync(root + d + rest)) return root + d + rest;
  }
  throw new Error('No Chromium found: set CHROME=/path/to/chrome');
}

/** Page at phone size; `without` removes browser features before the app loads. */
export async function open(url, { width = 390, height = 844, without = [], lang = 'en-GB', init } = {}) {
  const browser = await chromium.launch({ executablePath: browserPath(), args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: width < 800, locale: lang, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  // The app promises to send nothing: every request must be a GET to its own address.
  page.foreign = [];
  page.on('request', (r) => { if (!/^(blob|data):/.test(r.url()) && (new URL(r.url()).origin !== new URL(url).origin || r.method() !== 'GET')) page.foreign.push(`${r.method()} ${r.url()}`); });
  await page.addInitScript((names) => { for (const n of names) delete window[n]; }, without);
  if (init) await page.addInitScript(init);
  await page.goto(url);
  return { browser, page };
}

/** Wait for the analysis of n files, then choose the kind of film. */
export async function analysed(page, n, mode = 'beat') {
  await page.waitForFunction((k) => document.querySelectorAll('.tile:not(.add)').length === k && !document.querySelector('.load')
    && [...document.querySelectorAll('.tile:not(.add)')].every((x) => x.querySelector('img') || x.classList.contains('out')), n, { timeout: 180000 });
  await page.click(`#modes [data-v=${mode}]`);
}

export async function montage(page) {
  await page.click('#make');
  await page.waitForSelector('[data-screen=edit]', { timeout: 120000 });
}

export async function save(page, name, { quality = 720, timeout = 150000 } = {}) {
  await page.click((await page.getAttribute('body', 'data-mode')) === 'merge' ? '#save2' : '#save');
  await page.click(`#qualities [data-v="${quality}"]`);
  const t0 = Date.now();
  await page.click('#create');
  await page.waitForFunction(() => document.querySelector('#d-export .body').dataset.step === 'done' || !document.querySelector('#eerror').hidden, null, { timeout });
  const err = await page.evaluate(() => (document.querySelector('#eerror').hidden ? '' : document.querySelector('#eerror').textContent));
  if (err) throw new Error(`export: ${err} ${page.errors.join(' | ')}`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const file = out(name + dl.suggestedFilename().replace(/^.*\./, '.'));
  await dl.saveAs(file);
  return { file, seconds: (Date.now() - t0) / 1000 };
}

export function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,duration,sample_rate,channels,r_frame_rate,nb_read_frames', '-count_frames', '-of', 'json', file]));
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const vol = execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "$1" -af volumedetect -vn -f null - 2>&1 | grep -E 'mean|max'`, 'sh', file]).toString();
  return { duration: +j.format.duration, v, a, mean: +/mean_volume: (\S+)/.exec(vol)[1], max: +/max_volume: (\S+)/.exec(vol)[1] };
}

/** Raw RGB frame of a file, reduced to w x h. */
export const frame = (file, t, w = 90, h = 160) => execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
export const sheet = (file, dest, n = 24, cols = 8, dur = 15) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', `fps=${n / dur},scale=160:-1,tile=${cols}x${Math.ceil(n / cols)}`, '-frames:v', '1', dest]);
