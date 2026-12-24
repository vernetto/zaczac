// The interface.
import { t, lang, setLang, apply } from './i18n.js';
import { openMedia, closeMedia, kindOf } from './media.js';
import { analyze, deepen } from './analyze.js';
import { Project, dims, run, FORMATS } from './project.js';
import { STYLES } from './plan.js';
import { TRACKS, SR } from './music.js';
import { Player } from './player.js';
import { LOOKS, TITLE_FONT } from './render.js';
import { capabilities, exportFilm, canCopy, copyFilm, bitrate } from './export.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k != null));
  return e;
};
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#i-${name}`);
  s.setAttribute('aria-hidden', 'true');
  s.append(u);
  return s;
};
const num = (x, d = 1) => x.toLocaleString(lang, { maximumFractionDigits: d });
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const project = new Project();
const S = project.settings;
const STYLE_BG = { party: '#ff9ec4', travel: '#ffc46b', memories: '#e9cfa8', cinema: '#8fd3dc', story: '#b9e08c' };
/** Every chosen file: {id, name, state: 'wait'|'work'|'ok'|'error', progress, item, thumb} */
const files = [];
let nextId = 1;
let selected = -1;
let past = [];
let film = null;
let making = null;

// ---------- small things ----------

function show(screen) {
  document.body.dataset.screen = screen;
  window.scrollTo(0, 0);
}

function toast(text, action, onAction, ms = 6000) {
  const box = el('div', {}, el('span', { textContent: text }));
  if (action) box.append(el('button', { textContent: action, onclick: () => { box.remove(); onAction(); } }));
  $('toast').append(box);
  if (ms) setTimeout(() => box.remove(), ms);
}

/** Group of options where one is chosen; arrows move the choice, as in native radio buttons. */
function radios(box, options, current, onPick, fill = (b, o) => { b.textContent = o.label; }) {
  box.replaceChildren(...options.map((o) => {
    const b = el('button', { type: 'button' });
    b.setAttribute('role', 'radio');
    b.dataset.v = o.v;
    fill(b, o);
    b.onclick = () => { mark(o.v); onPick(o.v); };
    return b;
  }));
  const all = () => [...box.querySelectorAll('[role=radio]')];
  const mark = (v) => all().forEach((b) => {
    const on = b.dataset.v === String(v);
    b.setAttribute('aria-checked', on);
    b.tabIndex = on ? 0 : -1;
  });
  mark(current);
  if (!all().some((b) => b.tabIndex === 0) && all()[0]) all()[0].tabIndex = 0;
  box.onkeydown = (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const list = all();
    const i = list.indexOf(document.activeElement);
    if (!d || i < 0) return;
    e.preventDefault();
    const b = list[(i + d + list.length) % list.length];
    b.focus();
    b.click();
  };
  return mark;
}

function remember() {
  try { localStorage.setItem('zz-settings', JSON.stringify({ style: S.style, length: S.length, format: S.format })); } catch { /* storage blocked */ }
}
try {
  const o = JSON.parse(localStorage.getItem('zz-settings')) || {};
  if (STYLES[o.style]) S.style = o.style;
  if ([15, 30, 60].includes(o.length)) S.length = o.length;
  if (FORMATS[o.format]) S.format = o.format;
} catch { /* first visit */ }

// ---------- choosing and analysing files ----------

$('pick').onclick = () => $('files').click();
$('files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); if (['home', 'setup'].includes(document.body.dataset.screen)) addFiles([...e.dataTransfer.files]); });

function addFiles(list) {
  const good = list.filter(kindOf);
  if (!good.length) { if (list.length) toast(t('notMedia')); return; }
  const now = Date.now();
  for (const file of good) {
    if (files.some((f) => f.file.name === file.name && f.file.size === file.size && f.file.lastModified === file.lastModified)) continue;
    files.push({ id: `f${nextId++}`, file, chosen: now, state: 'wait', progress: 0, abort: new AbortController() });
  }
  show('setup');
  drawGrid();
  work();
}

let working = null;
/** One file at a time: decoding several videos together exhausts a phone's decoders. */
function work() {
  working ??= (async () => {
    const failed = [];
    for (let f; (f = files.find((x) => x.state === 'wait'));) {
      f.state = 'work';
      tile(f);
      try {
        const media = await openMedia(f.file);
        f.item = await analyze(f.id, media, { signal: f.abort.signal, onProgress: (p) => { f.progress = p; tile(f); progress(); } });
        f.item.chosen = f.chosen;
        f.state = 'ok';
        project.items.push(f.item);
      } catch (e) {
        if (f.abort.signal.aborted) continue;
        console.warn('cannot open', f.file.type, e);
        f.state = 'error';
        failed.push(f.file.name);
      }
      if (!files.includes(f)) project.items = project.items.filter((i) => i.id !== f.id);
      // Keep the order in which files were chosen.
      project.items.sort((a, b) => files.findIndex((x) => x.id === a.id) - files.findIndex((x) => x.id === b.id));
      drawGrid();
      progress();
    }
    working = null;
    if (failed.length) toast(t('cantOpen', { n: failed.slice(0, 3).join(', ') + (failed.length > 3 ? '…' : '') }), null, null, 9000);
  })();
  return working;
}

function dropFile(f) {
  f.abort.abort();
  files.splice(files.indexOf(f), 1);
  project.items = project.items.filter((i) => i.id !== f.id);
  if (f.item) closeMedia(f.item.media);
  drawGrid();
  if (!files.length) show('home');
}

const covers = new WeakMap();
/** The picture that stands for a file: the best one, never a black frame if there are others. */
function coverOf(item) {
  if (!covers.has(item)) {
    const mark = (th) => { const s = item.scan.reduce((a, b) => (Math.abs(b.t - th.t) < Math.abs(a.t - th.t) ? b : a)); return s.q * (s.bad || s.blurry ? 0.2 : 1) - 0.15 * Math.abs(th.t / (item.dur || 1) - 0.4); };
    covers.set(item, item.thumbs.map((th) => [mark(th), th.url]).sort((a, b) => b[0] - a[0])[0]?.[1] ?? '');
  }
  return covers.get(item);
}

let outs = new Map();
function drawGrid() {
  outs = new Map(project.triage().rejected.map((r) => [r.id, r.why]));
  $('count').textContent = files.length || '';
  $('grid').replaceChildren(...files.map((f) => { f.el = el('div', { className: 'tile' }); tile(f); return f.el; }),
    el('button', { className: 'tile add', id: 'add', onclick: () => $('files').click() }, icon('plus'), el('span', { textContent: t('add') })));
  $('make').disabled = !files.some((f) => f.state !== 'error');
}

function tile(f) {
  if (!f.el) return;
  const why = f.state === 'error' ? 'error' : outs.get(f.id);
  f.el.className = `tile${why ? ' out' : ''}`;
  const thumb = f.item && coverOf(f.item);
  const kill = el('button', { className: 'kill', onclick: () => dropFile(f) }, icon('x'));
  kill.setAttribute('aria-label', t('removeItem', { n: f.file.name }));
  f.el.replaceChildren(...[
    thumb && el('img', { src: thumb, alt: f.file.name }),
    f.state === 'work' && el('span', { className: 'load', style: `width:${f.progress * 100}%` }),
    why ? el('span', { className: 'tag', textContent: t(`out_${why}`) })
      : f.item?.kind === 'video' && el('span', { className: 'tag', textContent: clock(Math.round(f.item.dur)) }),
    kill].filter(Boolean));
}

// ---------- choices ----------

const LENGTHS = [['auto', null], ['30', 30], ['60', 60], ['120', 120], ['300', 300]];
const lengthName = (v) => (v === 'auto' ? t('len_auto') : v < 60 ? t('len_s', { n: v }) : t('len_m', { n: v / 60 }));

function drawMode() {
  document.body.dataset.mode = project.mode;
  $('make').textContent = t(project.merging ? 'makeMerge' : 'make');
  $('keepnote').textContent = t(project.choices.all ? 'keep_all_d' : 'keep_clean_d');
}

/** Choices of the merge, which appear both before and after it is made. */
function drawMergeChoices() {
  const keep = (box, after) => radios($(box), ['clean', 'all'].map((v) => ({ v, label: t(`keep_${v}`) })), project.choices.all ? 'all' : 'clean', (v) => after({ all: v === 'all' }));
  const length = (box, after) => radios($(box), LENGTHS.map(([v]) => ({ v, label: lengthName(v) })), String(project.choices.target ?? 'auto'), (v) => after({ target: v === 'auto' ? null : +v }));
  const before = (c) => { project.choices = { ...project.choices, ...c }; drawMode(); drawGrid(); };
  const after = (c) => { change(() => project.choose(c)); drawMergeChoices(); drawMode(); render(); };
  keep('keeps', before);
  keep('keeps2', after);
  length('mlengths', before);
  length('mlengths2', after);
  radios($('mformats'), ['auto', ...Object.keys(FORMATS)].map((v) => ({ v })), S.mergeFormat, (v) => { S.mergeFormat = v; }, (b, { v }) => {
    if (v === 'auto') { b.textContent = 'Auto'; b.setAttribute('aria-label', t('f_auto')); return; }
    shape(b, v);
  });
}

function shape(b, v) {
  const [w, h] = FORMATS[v];
  const k = 20 / Math.max(w, h);
  b.append(el('span', { className: 'shape', style: `width:${w * k}px;height:${h * k}px` }), el('span', { textContent: v }));
  b.setAttribute('aria-label', t(`f_${v.replace(':', '')}`));
}

function drawChoices() {
  radios($('modes'), ['merge', 'beat'].map((v) => ({ v })), project.mode, (v) => { project.mode = v; drawMode(); drawMusicRow(); drawGrid(); }, (b, { v }) => {
    b.className = 'modecard';
    // Three clips, three colours: whole and in order, or in pieces.
    const pieces = v === 'merge' ? [[0, 5], [1, 3.4], [2, 4.2]] : [[0, 1], [2, 0.7], [1, 1], [0, 0.6], [2, 1], [1, 0.7], [2, 0.8], [0, 1], [1, 0.6], [2, 1], [0, 0.8], [1, 1]];
    b.append(el('span', { className: 'pieces', ariaHidden: 'true' }, ...pieces.map(([c, w]) => el('i', { className: `c${c}`, style: `flex:${w}` }))),
      el('strong', { textContent: t(`mode_${v}`) }), el('small', { textContent: t(`mode_${v}_d`) }));
  });
  drawMode();
  drawMergeChoices();
  radios($('styles'), Object.keys(STYLES).map((v) => ({ v })), S.style, (v) => { S.style = v; remember(); drawMusicRow(); }, (b, { v }) => {
    b.className = 'stylecard';
    b.style.setProperty('--bg', STYLE_BG[v]);
    // The blocks show the real pace of the cuts: 1 second = 17 pixels.
    const pace = [1, 0.6, 1.2, 0.6, 0.9, 1.3, 0.7, 1, 0.6, 1.1, 0.8, 1].map((k) => el('i', { style: `width:${Math.max(6, k * STYLES[v].cut * 17)}px` }));
    b.append(el('span', { className: 'rhythm', ariaHidden: 'true' }, ...pace), el('strong', { textContent: t(`s_${v}`) }), el('small', { textContent: t(`s_${v}_d`) }));
  });
  radios($('lengths'), [15, 30, 60].map((v) => ({ v, label: `${v} s` })), S.length, (v) => { S.length = v; remember(); });
  radios($('formats'), Object.keys(FORMATS).map((v) => ({ v })), S.format, (v) => { S.format = v; remember(); }, (b, { v }) => shape(b, v));
  $('title1').value = $('title2').value = $('title3').value = S.title;
  drawMusicRow();
}

function musicName() {
  const m = project.music;
  if (m === 'none') return t(project.merging ? 'm_none_merge' : 'm_none');
  if (m === 'song') return project.song.name;
  return `${TRACKS[m].name[lang]}, ${TRACKS[m].mood[lang]}`;
}
function drawMusicRow() { for (const id of ['music1', 'music3']) $(id).querySelector('.grow').textContent = musicName(); }

const TITLES = ['title1', 'title2', 'title3'];
for (const id of TITLES) $(id).oninput = (e) => { S.title = e.target.value; for (const o of TITLES) if (o !== id) $(o).value = S.title; };
$('title2').onchange = () => refreshPicture();
for (const id of TITLES) $(id).onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
// The montage of the other kind is not what is on this page: making it is one tap away.
$('setupback').onclick = () => {
  const { plan, items } = project;
  if (!plan || (plan.mode === 'merge') !== project.merging) { show('home'); return; }
  // Something changed here in the meantime: the film has to follow.
  const same = plan.segs.every((s) => project.byId.has(s.item))
    && (!project.merging || (plan.choices === project.choices && plan.files.length === items.length && $('stage').style.getPropertyValue('--ar') === project.format.replace(':', '/')));
  if (same) show('edit'); else $('make').click();
};

// ---------- making ----------

const analysed = () => {
  const l = files.filter((f) => f.state !== 'error');
  return l.length ? l.reduce((a, f) => a + (f.state === 'ok' ? 1 : f.progress), 0) / l.length : 0;
};
function progress() {
  if (!making) return;
  const p = analysed();
  $('making-bar').value = p * 0.9;
  $('making-text').textContent = t((project.merging ? 'g' : 'w') + (p < 0.45 ? 1 : p < 1 ? 2 : 3));
  const list = files.filter((f) => f.state !== 'error');
  const at = list.findIndex((f) => f.state === 'work' || f.state === 'wait');
  $('making-sub').textContent = at < 0 || list.length < 2 ? '' : t('fileOf', { k: at + 1, n: list.length });
  // The icon being cut is one of the user's own pictures.
  const src = [...files].reverse().find((f) => f.item)?.item.thumbs[0].url;
  if (src && making.src !== src) {
    making.src = src;
    const img = new Image();
    img.onload = () => ['slice1', 'slice2'].forEach((id) => {
      const c = $(id).getContext('2d');
      const k = Math.max(270 / img.width, 270 / img.height);
      c.drawImage(img, (270 - img.width * k) / 2, (270 - img.height * k) / 2, img.width * k, img.height * k);
    });
    img.src = src;
  }
}

$('make').onclick = async () => {
  if (project.song && S.music === 'song' && project.song.loading) await project.song.loading;
  const me = (making = {});
  show('making');
  progress();
  await work();
  if (making !== me) return;
  if (!project.items.length) { making = null; show('setup'); toast(t('nothing')); return; }
  $('making-text').textContent = t(project.merging ? 'g3' : 'w3');
  $('making-bar').value = 0.93;
  past = [];
  if (project.merging) project.merge();
  else {
    const long = project.items.filter((i) => i.shallow);
    for (const [k, i] of long.entries()) {
      await deepen(i, { onProgress: (p) => { if (making === me) $('making-bar').value = (k + p) / long.length; } }).catch((e) => console.warn(e));
      if (making !== me) return;
    }
    project.build(1);
  }
  drawMergeChoices();
  try { await render(true, me); } catch (e) { console.error(e); }
  if (making !== me) return;
  making = null;
};
$('making-cancel').onclick = () => { making = null; show('setup'); };

// ---------- the montage ----------

const player = new Player($('view'), {
  onTime: (x) => {
    $('seek').value = x;
    $('seek').setAttribute('aria-valuetext', clock(x));
    $('clock').textContent = `${clock(x)} / ${clock(project.plan?.duration ?? 0)}`;
    const i = project.plan?.segs.findIndex((s) => x < s.start + s.dur) ?? -1;
    if (i !== player.cell) {
      player.cell = i;
      [...$('strip').children].forEach((c, k) => c.classList.toggle('now', k === i));
      const c = $('strip').children[i];
      drawPlaying();
      if (c && player.playing) $('strip').scrollTo({ left: c.offsetLeft - $('strip').clientWidth / 2, behavior: 'smooth' });
    }
  },
  onState: (on) => {
    $('stage').classList.toggle('playing', on);
    for (const id of ['play', 'play2']) {
      $(id).querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
      $(id).setAttribute('aria-label', t(on ? 'pause' : 'play'));
    }
  },
});

const scene = () => ({
  plan: project.plan, items: project.byId, grid: project.grid, look: project.look, fill: S.fill,
  title: S.title.trim(), pulse: project.merging || project.music === 'none' ? 0 : project.style.pulse,
});

let version = 0;
let soundJob = Promise.resolve();
/** Show the current plan; the soundtrack follows as soon as it is mixed. */
async function render(rewind = false, me = null) {
  const v = ++version;
  film = null;
  if (S.title.trim()) await document.fonts.load(`800 40px ${TITLE_FONT}`).catch(() => {});
  if (rewind) player.t = 0;
  // Half resolution is plenty for a phone preview and keeps it fluid.
  const { W, H } = dims(project.format, 480);
  drawEdit();
  await player.load(scene(), W, H);
  soundJob = project.soundtrack().then((snd) => {
    if (v !== version) return;
    project.sound = snd;
    player.setSound(snd);
  });
  await soundJob;
  if (me && making !== me) return;
  if (me) { $('making-text').textContent = t(project.merging ? 'g4' : 'w4'); $('making-bar').value = 1; await new Promise((r) => setTimeout(r, 350)); if (making !== me) return; show('edit'); }
  player.onTime(player.t);
}

async function refreshPicture() {
  if (document.body.dataset.screen !== 'edit') return;
  film = null;
  if (S.title.trim()) await document.fonts.load(`800 40px ${TITLE_FONT}`).catch(() => {});
  const { W, H } = dims(project.format, 480);
  $('stage').style.setProperty('--ar', project.format.replace(':', '/'));
  const { sound } = project;
  await player.load(scene(), W, H);
  if (sound) player.setSound(sound);
}

function change(fn) {
  past.push(project.plan);
  if (past.length > 40) past.shift();
  player.pause();
  fn();
  $('undo').disabled = false;
}

const thumbOf = (x) => {
  const th = project.byId.get(x.item)?.thumbs ?? [];
  return th.reduce((a, b) => (Math.abs(b.t - x.src - 0.3) < Math.abs(a.t - x.src - 0.3) ? b : a), th[0])?.url ?? '';
};

function drawEdit() {
  const { plan } = project;
  $('stage').style.setProperty('--ar', project.format.replace(':', '/'));
  $('undo').disabled = !past.length;
  $('seek').max = plan.duration;
  player.cell = -1;
  if (plan.mode === 'merge') { $('strip').replaceChildren(); selected = -1; drawCards(); return; }
  $('summary').textContent = t('summary', { n: plan.segs.length, t: clock(plan.duration) });
  if (selected >= plan.segs.length) selected = -1;
  $('strip').replaceChildren(...plan.segs.map((s, i) => {
    const b = el('button', { className: 'cell', onclick: () => select(i) }, el('img', { src: thumbOf(s), alt: '' }));
    // Width follows duration, within finger-friendly limits.
    b.style.width = `${Math.max(44, Math.min(120, 26 + s.dur * 20))}px`;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', i === selected);
    b.setAttribute('aria-label', t('moment', { n: i + 1, t: num(s.dur) }));
    return b;
  }));
  drawTools();
}

// ---------- the files of a merge ----------

const nameOf = (id) => files.find((f) => f.id === id)?.file.name ?? '';
const span = (a, b) => { const c = (x) => (b - a < 10 && b < 600 ? `${Math.floor(x / 60)}:${(Math.floor((x % 60) * 10) / 10).toLocaleString(lang, { minimumIntegerDigits: 2, minimumFractionDigits: 1 })}` : clock(x)); return `${c(a)}–${c(b)}`; };
/** Files whose list of removed parts was opened in full. */
const opened = new Set();

function drawCards() {
  const { plan } = project;
  const on = plan.files.filter((f) => f.on);
  $('summary').textContent = t(on.length === 1 ? 'sumMerge1' : 'sumMerge', { n: on.length, t: clock(plan.duration) });
  const lost = plan.files.reduce((n, f) => { const d = project.byId.get(f.id).dur; return n + (d - (f.on ? f.kept : 0) > 0.05 ? d - (f.on ? f.kept : 0) : 0); }, 0);
  const trimmed = plan.files.some((f) => f.parts.some((p) => p.why === 'length'));
  $('mnote').textContent = [
    plan.desperate && !plan.all ? t('desperateM') : lost > 0.3 || on.length < plan.files.length ? t('tookOut', { t: lost < 60 ? `${num(lost, 0)} s` : clock(lost) }) : t(plan.all ? 'allIn' : 'nothingOut'),
    plan.target && !plan.all ? (plan.tight ? t('tight') : trimmed ? '' : t('already')) : '',
  ].filter(Boolean).join(' ');
  $('cards').replaceChildren(...plan.files.map((f, i) => card(f, i, plan)));
  drawPlaying();
}

function drawPlaying() {
  if (project.plan?.mode !== 'merge') return;
  const now = project.plan.segs[Math.max(0, player.cell)]?.item;
  for (const c of $('cards').children) c.classList.toggle('now', c.dataset.id === now);
}

const act = (label, name, onclick, className = 'mini-act') => {
  const b = el('button', { className, textContent: label, onclick });
  if (name) b.setAttribute('aria-label', name);
  return b;
};

function card(f, i, plan) {
  const item = project.byId.get(f.id);
  const name = nameOf(f.id);
  const li = el('li', { className: `card${f.on ? '' : ' off'}` });
  li.dataset.id = f.id;
  /** Change the film, then stay on this file. */
  const redo = async (fn, at) => {
    change(fn);
    drawMergeChoices();
    const segs = project.plan.segs.filter((s) => s.item === f.id);
    const s = segs.find((x) => at !== undefined && at < x.src + x.dur) ?? segs[0];
    if (s) player.t = s.start + s.tdur + (at === undefined ? 0 : clampTo(at - s.src - 0.5, 0, s.dur - 0.1));
    await render();
  };
  const full = f.on && (item.kind === 'photo' || item.dur - f.kept < 0.05);
  const state = !f.on
    ? (f.by === 'out' ? t('outUser') : t(`out${f.why[0].toUpperCase()}${f.why.slice(1)}`, { n: nameOf(f.of) }))
    : item.kind === 'photo' ? t('photoFor', { a: num(f.kept) }) : t(full ? 'keptFull' : 'keptOf', { a: clock(Math.round(f.kept)), b: clock(Math.round(item.dur)) });

  const grip = el('button', { className: 'icon grip' }, icon('grip'));
  grip.setAttribute('aria-label', t('drag', { n: name }));
  grip.onpointerdown = (e) => startDrag(e, li, f.id);
  grip.onkeydown = (e) => { const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (d) { e.preventDefault(); shift(f.id, i + d, 'grip'); } };
  const pic = el('button', { className: 'pic', disabled: !f.on, onclick: () => { const s = plan.segs.find((x) => x.item === f.id); if (s) player.seek(s.start + s.tdur + 0.05); } },
    el('img', { src: coverOf(item), alt: '' }), el('span', { className: 'nth', textContent: i + 1 }));
  pic.setAttribute('aria-label', t('goTo', { n: name }));
  const step = (d, id) => {
    const b = el('button', { className: 'icon step', disabled: i + d < 0 || i + d >= plan.files.length, onclick: () => shift(f.id, i + d, id) }, icon(id));
    b.setAttribute('aria-label', t(id, { n: name }));
    b.dataset.act = id;
    return b;
  };
  const bar = item.kind === 'video' && el('div', { className: 'bar2', ariaHidden: 'true' }, ...f.parts.map((p) => el('i', { className: f.on && p.on ? 'in' : 'cut', style: `flex:${p.b - p.a}` })));
  li.append(el('div', { className: 'top' }, grip, pic, el('div', { className: 'what' }, el('strong', { textContent: name }), el('span', { textContent: state }), bar || null), el('div', { className: 'steps' }, step(-1, 'up'), step(1, 'dn'))));

  if (f.on && f.like) li.append(el('p', { className: 'hint', textContent: t('like', { n: nameOf(f.like) }) }));
  const parts = f.on ? f.parts.filter((p) => p.key) : [];
  const shown = opened.has(f.id) ? parts : parts.slice(0, 3);
  if (parts.length) {
    const ul = el('ul', { className: 'gone' }, ...shown.map((p) => {
      const when = span(p.a, p.b);
      return el('li', { className: p.back ? 'back' : '' }, el('span', {}, el('b', { textContent: when }), ` ${t(`why_${p.why}`)}`),
        act(t(p.back ? 'takeOut' : 'putBack'), t(p.back ? 'takeOutN' : 'putBackN', { n: `${when}, ${name}` }), () => redo(() => project.putBack(p.key, !p.back), p.a)));
    }));
    li.append(ul);
    if (parts.length > shown.length) li.append(act(t('more', { n: parts.length - shown.length }), null, () => { opened.add(f.id); drawCards(); }));
  }
  const foot = el('div', { className: 'cardfoot' });
  if (!f.on) foot.append(act(t('putBack'), t('putBackN', { n: name }), () => redo(() => project.whole(f.id, f.by === 'out' && !f.why ? null : 'in')), 'mini-act strong'));
  else {
    if (!full && item.kind === 'video') foot.append(act(t('wholeFile'), `${t('wholeFile')}: ${name}`, () => redo(() => project.whole(f.id, 'in'))));
    if (f.by === 'in' && !f.why && !plan.all) foot.append(act(t('asBefore'), `${t('asBefore')}: ${name}`, () => redo(() => project.whole(f.id, null))));
    if (plan.files.filter((x) => x.on).length > 1) foot.append(act(t('takeOut'), t('takeOutN', { n: name }), () => redo(() => project.whole(f.id, 'out'))));
  }
  li.append(foot);
  return li;
}
const clampTo = (x, a, b) => Math.max(a, Math.min(b, x));

async function shift(id, to, focus) {
  if (to < 0 || to >= project.plan.files.length) return;
  change(() => project.reorder(id, to));
  player.t = 0;
  const done = render();
  const c = [...$('cards').children].find((x) => x.dataset.id === id);
  c?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const b = c?.querySelector(focus === 'grip' ? '.grip' : `[data-act=${focus}]`);
  (b?.disabled ? c.querySelector('.grip') : b)?.focus({ preventScroll: true });
  await done;
}

/** Drag a card by its handle: the others make room, the list scrolls near its edges. */
function startDrag(e, li, id) {
  if (e.button) return;
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  const all = [...$('cards').children];
  const from = all.indexOf(li);
  const boxes = all.map((c) => { const r = c.getBoundingClientRect(); return { top: r.top + scrollY, h: r.height }; });
  const gap = all.length > 1 ? boxes[1].top - boxes[0].top - boxes[0].h : 0;
  const y0 = e.clientY + scrollY;
  let y = e.clientY;
  let to = from;
  let alive = true;
  li.classList.add('drag');
  const place = () => {
    const dy = y + scrollY - y0;
    const mid = boxes[from].top + dy + boxes[from].h / 2;
    to = boxes.filter((b, k) => k !== from && b.top + b.h / 2 < mid).length;
    all.forEach((c, k) => {
      const move = k === from ? dy : k > from && k <= to ? -(boxes[from].h + gap) : k < from && k >= to ? boxes[from].h + gap : 0;
      c.style.transform = move ? `translateY(${move}px)` : '';
    });
  };
  const roll = () => {
    if (!alive) return;
    const v = y > innerHeight - 170 ? 9 : y < $('stage').getBoundingClientRect().bottom + 70 ? -9 : 0;
    if (v) { scrollBy(0, v); place(); }
    requestAnimationFrame(roll);
  };
  const end = (ok) => {
    alive = false;
    grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
    li.classList.remove('drag');
    for (const c of all) c.style.transform = '';
    if (ok && to !== from) shift(id, to, 'grip');
  };
  grip.onpointermove = (ev) => { y = ev.clientY; place(); };
  grip.onpointerup = () => end(true);
  grip.onpointercancel = () => end(false);
  requestAnimationFrame(roll);
}

function drawTools() {
  const { plan } = project;
  const on = selected >= 0;
  $('tools').hidden = !on;
  [...$('strip').children].forEach((c, i) => c.setAttribute('aria-selected', i === selected));
  if (on) {
    const s = plan.segs[selected];
    const off = { left: selected === 0, right: selected === plan.segs.length - 1, shorter: s.beats <= 1, longer: s.beats >= 24, remove: plan.segs.length < 2 };
    for (const b of $('tools').children) b.disabled = !!off[b.dataset.act];
    $('note').textContent = t('moment', { n: selected + 1, t: num(s.dur) });
    return;
  }
  const out = plan.rejected;
  const why = [...new Set(out.map((r) => t(`out_${r.why}`)))].join(', ');
  $('note').textContent = plan.desperate ? t('desperate') : plan.short ? t('short')
    : out.length === 1 ? t('leftOut1', { why }) : out.length ? t('leftOut', { n: out.length, why }) : t('tapHint');
}

function select(i) {
  selected = selected === i ? -1 : i;
  drawTools();
  if (selected >= 0) {
    player.pause();
    const s = project.plan.segs[i];
    player.seek(s.start + Math.min(s.dur * 0.4, s.tdur + 0.05));
  }
}

const toggle = () => (player.playing ? player.pause() : player.play());
$('play').onclick = toggle;
$('play2').onclick = toggle;
$('seek').oninput = (e) => player.seek(+e.target.value);
$('editback').onclick = () => { player.pause(); show('setup'); };
$('undo').onclick = () => { if (!past.length) return; player.pause(); project.restore(past.pop()); drawMergeChoices(); drawMode(); render(); };
$('again').onclick = () => { change(() => project.build(project.seed + 1)); selected = -1; render(true); };
document.addEventListener('visibilitychange', () => { if (document.hidden) player.pause(); });

$('tools').onclick = async (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const i = selected;
  if (!act || i < 0) return;
  if (act === 'replace') { openReplace(i); return; }
  change(() => {
    if (act === 'left') { project.move(i, -1); selected = i - 1; }
    if (act === 'right') { project.move(i, 1); selected = i + 1; }
    if (act === 'shorter') project.stretch(i, -1);
    if (act === 'longer') project.stretch(i, 1);
    if (act === 'remove') { project.remove(i); selected = Math.min(i, project.plan.segs.length - 1); }
  });
  const s = project.plan.segs[selected];
  player.t = s.start + s.tdur;
  await render();
  $('strip').children[selected]?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
};

function openReplace(i) {
  const alts = project.options(i);
  $('noalts').hidden = alts.length > 0;
  $('alts').replaceChildren(...alts.map((a, k) => {
    const b = el('button', { className: 'tile', onclick: async () => {
      $('d-replace').close();
      change(() => project.replace(i, a));
      const s = project.plan.segs[i];
      player.t = s.start + s.tdur;
      await render();
    } }, el('img', { src: thumbOf(a), alt: '' }), a.used && el('span', { className: 'tag', textContent: t('usedTag') }));
    b.setAttribute('aria-label', `${k + 1}. ${files.find((f) => f.id === a.item)?.file.name ?? ''} ${a.kind === 'video' ? clock(a.src) : ''}`);
    return b;
  }));
  $('d-replace').showModal();
}

// ---------- music ----------

let listen = null;
function stopListen() { listen?.node.stop(); listen?.ac.close(); listen = null; }

async function listenTo(id, btn) {
  const was = listen?.id;
  stopListen();
  drawTracks();
  if (was === id) return;
  const ac = new AudioContext();
  const s = await run('synth', { id, beats: 32 });
  const buffer = new AudioBuffer({ length: s.left.length, numberOfChannels: 2, sampleRate: SR });
  buffer.copyToChannel(s.left, 0);
  buffer.copyToChannel(s.right, 1);
  const node = new AudioBufferSourceNode(ac, { buffer });
  node.connect(ac.destination);
  if (!$('d-music').open) { ac.close(); return; }
  stopListen();
  listen = { id, ac, node };
  node.onended = () => { if (listen?.node === node) { stopListen(); drawTracks(); } };
  // Skip the quiet opening.
  node.start(0, s.period * 8);
  drawTracks();
}

function drawTracks() {
  const opts = [
    ...(project.merging ? [{ v: 'none', label: t('m_none_merge') }] : [{ v: 'auto', label: t('m_auto'), sub: TRACKS[project.style.music].name[lang] }]),
    ...Object.entries(TRACKS).map(([v, k]) => ({ v, label: k.name[lang], sub: `${k.mood[lang]}, ${k.bpm} bpm`, listen: true })),
    { v: 'song', label: t('m_song'), sub: project.reading ? t('m_reading') : project.song ? `${project.song.name}: ${project.song.confidence > 0 ? t('m_bpm', { n: Math.round(project.song.bpm) }) : t('m_weak')}` : t('m_pick') },
    ...(project.merging ? [] : [{ v: 'none', label: t('m_none') }]),
  ];
  const chosen = project.merging ? S.mergeMusic : S.music;
  radios($('tracks'), opts, chosen, (v) => {
    if (v === 'song') { $('songfile').click(); if (!project.song) { drawTracks(); return; } }
    setMusic(v);
  }, (b, o) => { b.append(o.label, ...(o.sub ? [el('small', { textContent: o.sub })] : [])); });
  [...$('tracks').children].forEach((b, i) => {
    const o = opts[i];
    const row = el('div', { className: `track${o.v === chosen ? ' on' : ''}` });
    b.replaceWith(row);
    row.append(b);
    if (o.listen) {
      const p = el('button', { className: 'icon', onclick: () => listenTo(o.v) }, icon(listen?.id === o.v ? 'pause' : 'play'));
      p.setAttribute('aria-label', listen?.id === o.v ? t('m_stop') : t('m_listen', { n: o.label }));
      row.append(p);
    }
  });
  $('mix').value = (project.merging ? S.mergeLevel : project.balance) * 100;
  $('mixlabel').textContent = t(project.merging ? 'musicLevel' : 'mixLabel');
  $('mixbox').hidden = project.music === 'none';
}

let musicChanged = false;
function setMusic(v) {
  if (project.merging) S.mergeMusic = v; else S.music = v;
  musicChanged = true;
  drawMusicRow();
  drawTracks();
}
$('mix').oninput = (e) => { if (project.merging) S.mergeLevel = e.target.value / 100; else S.balance = e.target.value / 100; };
$('mix').onchange = () => { if (document.body.dataset.screen === 'edit' && !musicChanged) render(); };
$('songfile').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  project.reading = true;
  drawTracks();
  try {
    await project.loadSong(f);
    project.reading = false;
    setMusic('song');
  } catch (err) {
    project.reading = false;
    drawTracks();
    toast(t(err.message === 'short' ? 'm_short' : 'm_bad'));
  }
};
const openMusic = () => { player.pause(); musicChanged = false; drawTracks(); $('d-music').showModal(); };
for (const id of ['music1', 'music2', 'music3', 'music4']) $(id).onclick = openMusic;
$('d-music').addEventListener('close', () => {
  stopListen();
  // Another song has another beat: the montage is made again on it, with the same seed.
  if (musicChanged && document.body.dataset.screen === 'edit') {
    if (project.merging) render();
    else { change(() => project.build()); selected = -1; render(true); }
  }
  musicChanged = false;
});

// ---------- appearance ----------

$('lenbtn').onclick = () => { player.pause(); $('d-length').showModal(); };
$('lookbtn2').onclick = () => $('lookbtn').click();
$('lookbtn').onclick = () => {
  player.pause();
  if (project.merging) {
    radios($('looks'), LOOKS.map((v) => ({ v, label: t(`l_${v}`) })), S.mergeLook, (v) => { S.mergeLook = v; refreshPicture(); });
    radios($('mformats2'), ['auto', ...Object.keys(FORMATS)].map((v) => ({ v, label: v === 'auto' ? t('formatIs', { f: project.shape.format }) : `${t(`f_${v.replace(':', '')}`)}, ${v}` })), S.mergeFormat, (v) => { S.mergeFormat = v; drawMergeChoices(); refreshPicture(); });
  } else radios($('looks'), ['auto', ...LOOKS].map((v) => ({ v, label: t(`l_${v}`) })), S.look, (v) => { S.look = v; refreshPicture(); });
  radios($('fills'), ['auto', 'crop', 'blur'].map((v) => ({ v, label: t(`fill_${v}`) })), S.fill, (v) => { S.fill = v; refreshPicture(); });
  $('d-look').showModal();
};

// ---------- saving ----------

let caps = null;
let quality = null;
let job = null;
const step = (s) => { $('d-export').querySelector('.body').dataset.step = s; };

function drawExport() {
  const { duration } = project.plan;
  $('elong').hidden = quality === 'copy' || duration < 90 || caps.way === 'record';
  $('elong').textContent = t('longNote', { t: clock(duration) });
  if (quality === 'copy') {
    const used = new Set(project.plan.segs.map((s) => s.item));
    $('esize').textContent = `${t('copyNote')} ${t('size', { n: num(files.filter((f) => used.has(f.id)).reduce((n, f) => n + f.file.size, 0) / 1e6, 0) })}.`;
    $('enote').hidden = true;
    $('create').disabled = false;
    return;
  }
  const { W, H } = dims(project.format, quality);
  const mb = ((bitrate(W, H) + 160000) * duration) / 8e6;
  $('esize').textContent = `${W}×${H}. ${t('size', { n: num(mb, 0) })}`;
  $('enote').hidden = caps.way !== null && caps.way !== 'record' && caps.ext === 'mp4';
  $('enote').textContent = !caps.way ? t('noSave') : caps.way === 'record' ? t('recNote', { n: Math.ceil(project.plan.duration) }) : t('webmNote');
  $('create').disabled = !caps.way;
}

$('save2').onclick = () => $('save').click();
$('save').onclick = async () => {
  player.pause();
  $('eerror').hidden = true;
  if (film) { step('done'); $('d-export').showModal(); return; }
  caps = await capabilities(...Object.values(dims(project.format, 720)));
  // Untouched pictures only if nothing has to be drawn on them.
  const copy = project.merging && !S.title.trim() && S.mergeLook === 'natural' && S.mergeFormat === 'auto' && (await canCopy(project.plainPlan(), project.byId).catch(() => false));
  if (!copy && quality === 'copy') quality = null;
  // Enlarging small clips would only make a bigger file.
  const big = !project.merging || project.items.some((i) => Math.min(i.w, i.h) > 800);
  quality ??= copy && project.choices.all ? 'copy' : caps.way === 'record' || !big ? 720 : 1080;
  radios($('qualities'), [...(copy ? ['copy'] : []), 720, 1080].map((v) => ({ v, label: v === 'copy' ? t('qcopy') : `${t(`q${v}`)}, ${v}p` })), quality, (v) => { quality = v === 'copy' ? v : +v; drawExport(); });
  drawExport();
  step('choose');
  $('d-export').showModal();
};

$('create').onclick = async () => {
  job = new AbortController();
  const mine = job;
  let hidden = false;
  const onHide = () => { hidden ||= document.hidden; };
  document.addEventListener('visibilitychange', onHide);
  step('work');
  ring(0);
  try {
    await soundJob;
    await player.settle();
    // Free the preview's decoders: phones have few.
    await player.renderer?.close();
    const o = { scene: scene(), sound: project.sound, title: S.title.trim(), signal: mine.signal, onProgress: ring };
    if (quality === 'copy') {
      o.scene.plan = project.plainPlan();
      o.sound = await project.mergeSound(o.scene.plan);
    } else Object.assign(o, dims(project.format, quality));
    const out = await (quality === 'copy' ? copyFilm(o) : exportFilm(o));
    const name = `${(S.title.trim() || 'zaczac').replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40).replace(/^-|-$/g, '') || 'zaczac'}.${out.ext}`;
    film = { ...out, file: new File([out.blob], name, { type: out.blob.type }) };
    if ($('result').src) URL.revokeObjectURL($('result').src);
    const url = URL.createObjectURL(film.file);
    $('result').src = url;
    $('download').href = url;
    $('download').download = name;
    $('einfo').textContent = t('readyD', { w: out.W, h: out.H, n: num(out.blob.size / 1e6) });
    $('ewebm').hidden = out.ext === 'mp4';
    $('share').hidden = !navigator.canShare?.({ files: [film.file] });
    step('done');
  } catch (e) {
    if (e.name !== 'Cancelled') {
      console.error(e);
      $('eerror').textContent = t(hidden && caps.way === 'record' ? 'hiddenNote' : 'failed');
      $('eerror').hidden = false;
    }
    step('choose');
  } finally {
    document.removeEventListener('visibilitychange', onHide);
    job = null;
  }
};

function ring(p, left) {
  $('ringp').style.strokeDasharray = `${p * 100} 100`;
  $('epct').textContent = `${Math.round(p * 100)}%`;
  $('ebar').value = p;
  $('eleft').textContent = left == null ? '' : left > 90 ? t('left_m', { n: Math.round(left / 60) }) : t('left_s', { n: Math.max(1, Math.round(left)) });
}
$('ecancel').onclick = () => job?.abort();
$('d-export').addEventListener('close', () => { job?.abort(); $('result').pause(); });
$('share').onclick = () => navigator.share({ files: [film.file], title: S.title.trim() || undefined }).catch((e) => { if (e.name !== 'AbortError') $('download').click(); });
$('fresh').onclick = () => { if (confirm(t('startOverQ'))) { leaving = true; location.reload(); } };

let leaving = false;
addEventListener('beforeunload', (e) => { if (files.length && !leaving) e.preventDefault(); });

// ---------- dialogs, language, installation ----------

for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => { if (e.target === d && !(d.id === 'd-export' && job)) d.close(); });
  d.querySelector('[data-close]').onclick = () => d.close();
}
$('about').onclick = () => $('d-about').showModal();

function drawLang() {
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', b.dataset.lang === lang);
  drawChoices();
  if (files.length) drawGrid();
  if (project.plan) drawEdit();
}
for (const b of document.querySelectorAll('[data-lang]')) b.onclick = () => { setLang(b.dataset.lang); drawLang(); };
apply();
drawLang();

capabilities(720, 1280).then((c) => { $('nosave').hidden = !!c.way; });

let prompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; $('install').hidden = false; });
$('install').onclick = async () => { await prompt?.prompt(); $('install').hidden = true; };

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const had = !!navigator.serviceWorker.controller;
  const again = () => { leaving = true; location.reload(); };
  // The new version is already saved and in charge: this page only has to be opened again. At once
  // if nothing has been chosen yet, otherwise when the user says so.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) return;
    if (!files.length && document.body.dataset.screen === 'home') again(); else toast(t('update'), t('refresh'), again, 0);
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w.addEventListener('statechange', () => { if (w.state === 'activated' && !had) toast(t('offline'), null, null, 3500); });
    });
  }).catch(() => {});
}

// For the automatic tests only.
if (location.hash === '#test') window.zaczac = { project, player };
