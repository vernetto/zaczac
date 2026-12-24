// The intelligent merge: several files become one coherent film. Files follow one another in the
// order in which they were shot, each as one passage (or a few, in their own order), with their own
// sound; only what is useless goes. Pure and deterministic, like plan.js.
//
// An item is the analysed file of analyze.js. Here `scan` is used: samples over the whole length
// ({t, m, q, blurry, bad, cut}; four a second, or about one a second in the middle of long files),
// and `sound`: {level, power} every 20 ms, {speech} every quarter of a second.
import { clamp, mean, median } from './util.js';
import { sigDistance } from './metrics.js';
import { rejectReason, itemScore, sameContent } from './plan.js';
import { FINE, STEP, loudness } from './sound.js';

export const PHOTO_SECONDS = 4;
const DISSOLVE = 0.5;
const MINUTE = 60000;

// ---------- story order ----------

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Shooting time written in a file name by phones, cameras and chats, or null. */
export function nameDate(name) {
  const m = /(?<!\d)((?:19|20)\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_. T]*(?:at )?([01]\d|2[0-3])[-_.:h]?([0-5]\d)[-_.:m]?([0-5]\d)?(?!\d{4}))?/.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  if (h !== undefined) return +new Date(+y, mo - 1, +d, +h, +mi, +(s || 0));
  // "VID-20260801-WA0003": the day and a counter. Noon, then in order of number.
  const k = /WA(\d+)/i.exec(name);
  return +new Date(+y, mo - 1, +d, 12, 0, Math.min(3599, k ? +k[1] : 0));
}

/**
 * When an item was shot and how we know: the recording date inside the file, then its name, then
 * the date of the file. The last one is useless when it is the moment of the choice, because some
 * phones hand over a fresh copy.
 */
export function shotAt(item) {
  if (item.dateFrom === 'inside') return item.date;
  const byName = nameDate(item.name || '');
  if (byName) return byName;
  if (item.date && !(item.chosen && item.chosen - item.date < 3 * MINUTE)) return item.date;
  return null;
}

/** Ids in story order: by time; files without a time go next to their neighbours by name. */
export function storyOrder(items) {
  const byName = (a, b) => natural.compare(a.name || '', b.name || '');
  const known = items.filter((i) => shotAt(i) !== null).sort((a, b) => shotAt(a) - shotAt(b) || byName(a, b));
  const out = [...known];
  const root = (i) => (i.name || '').replace(/\.\w+$/, '').replace(/\d+\D*$/, '').toLowerCase();
  for (const i of items.filter((x) => shotAt(x) === null).sort(byName)) {
    const before = out.filter((o) => root(o) === root(i) && byName(o, i) <= 0).sort(byName).at(-1);
    const after = before ? null : out.filter((o) => root(o) === root(i)).sort(byName)[0];
    if (before) out.splice(out.indexOf(before) + 1, 0, i);
    else if (after) out.splice(out.indexOf(after), 0, i);
    else out.push(i);
  }
  return out.map((i) => i.id);
}

// ---------- listening: utterances and pauses ----------

const known = new WeakMap();

/** What a file sounds like: `voices` (stretches of sound without a pause) and `quiet` ones. */
export function study(item) {
  if (known.has(item)) return known.get(item);
  const out = { voices: [], quiet: [], floor: 0, talkLevel: 0 };
  const level = item.sound?.level;
  if (level?.length) {
    const sorted = Float32Array.from(level).sort();
    out.floor = sorted[Math.floor(sorted.length * 0.1)];
    const limit = Math.max(out.floor * 2.2, 0.0012);
    let from = -1;
    const close = (end) => { if (from >= 0) out.voices.push({ a: from * FINE, b: end * FINE }); from = -1; };
    for (let f = 0; f < level.length; f++) {
      if (level[f] >= limit) { if (from < 0) from = f; } else close(f);
    }
    close(level.length);
    // A gap shorter than a fifth of a second belongs to the word: the closed lips of a "p".
    out.voices = out.voices.reduce((l, v) => { if (l.length && v.a - l.at(-1).b < 0.2) l.at(-1).b = v.b; else l.push(v); return l; }, []);
    for (const v of out.voices) {
      const s = item.sound.speech.slice(Math.floor(v.a / STEP), Math.max(Math.floor(v.a / STEP) + 1, Math.ceil(v.b / STEP)));
      v.speech = mean([...s]);
      let e = 0;
      for (let f = Math.round(v.a / FINE); f < Math.round(v.b / FINE); f++) e += level[f] ** 2;
      v.level = Math.sqrt(e / Math.max(1, Math.round((v.b - v.a) / FINE)));
      v.talk = v.speech > 0.3 && v.b - v.a > 0.12;
    }
    out.talkLevel = median(out.voices.filter((v) => v.talk).map((v) => v.level));
    let p = 0;
    for (const v of [...out.voices, { a: item.dur, b: item.dur }]) { if (v.a - p > 0.001) out.quiet.push({ a: p, b: v.a }); p = v.b; }
  } else out.quiet.push({ a: 0, b: item.dur });
  known.set(item, out);
  return out;
}

/** Can the film be cut here without breaking a word? */
export const isSafeCut = (item, t) => t <= 0.001 || t >= item.dur - 0.001 || !study(item).voices.some((v) => v.talk && t > v.a + 0.001 && t < v.b - 0.001);

const nearest = (item, t) => {
  const s = item.scan;
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (s[m].t < t) lo = m + 1; else hi = m; }
  return lo && t - s[lo - 1].t < s[lo].t - t ? s[lo - 1] : s[lo];
};

/**
 * Best instant to cut near `want`, inside [lo, hi]: in a pause, where the picture rests, on a
 * change of scene. `left` and `right` say how dear each second is in the two directions.
 * Returns null if every instant falls inside a word.
 */
export function bestCut(item, want, lo, hi, left = 1, right = 1) {
  const { voices, quiet } = study(item);
  const scenes = item.scan.filter((s) => s.cut && s.near !== false && s.t >= lo && s.t <= hi).map((s) => s.t);
  let best = null;
  let v = 0;
  let q = 0;
  for (let t = Math.max(0, lo); t <= Math.min(item.dur, hi) + 1e-6; t += FINE) {
    while (v < voices.length && voices[v].b < t) v++;
    while (q < quiet.length && quiet[q].b < t) q++;
    const in_ = voices[v] && t > voices[v].a ? voices[v] : null;
    if (in_?.talk) continue;
    let cost = (t < want ? (want - t) * left : (t - want) * right) + (in_ ? 1.2 : 0);
    const pause = !in_ && quiet[q];
    if (pause) {
      // In the middle of the pause, or a fifth of a second away from the voice if it is long.
      const away = Math.min(t - pause.a || 0, pause.b - t);
      cost += 0.6 * (1 - clamp(away / 0.2, 0, 1));
    }
    const s = nearest(item, t);
    if (s) cost += clamp(((s.m.motion || 0) - 0.02) * 4, 0, 0.5);
    if (scenes.some((x) => Math.abs(x - t) < 0.02)) cost -= 0.5;
    if (!best || cost < best.cost - 1e-9) best = { t, cost };
  }
  return best?.t ?? null;
}

// ---------- what is useless inside a file ----------

/** The phone being raised or put away: everything moves far more than in the rest of the clip. */
const shakes = (item) => {
  const usual = median(item.scan.filter((s) => s.near).map((s) => s.m.motion));
  return (s) => s.near && s.m.motion > Math.max(0.1, usual * 2.5);
};

/** Stretches of consecutive samples that satisfy `f`, as {a, b, list}; one odd sample is forgiven. */
function runs(item, f) {
  const s = item.scan;
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (!f(s[i])) continue;
    let j = i;
    while (j + 1 < s.length && (f(s[j + 1]) || (j + 2 < s.length && f(s[j + 2])))) j++;
    // From the last good sample to the first good one: no black flash at the join.
    out.push({ a: i ? s[i - 1].t : 0, b: j + 1 < s.length ? s[j + 1].t : item.dur, list: s.slice(i, j + 1) });
    i = j;
  }
  return out;
}

const most = (list) => { const n = {}; for (const x of list) if (x) n[x] = (n[x] || 0) + 1; return Object.keys(n).sort((a, b) => n[b] - n[a])[0]; };

const uselessOf = new WeakMap();
/** Parts of a video that add nothing: [{a, b, why}], in order, never cutting a word. */
export function useless(item) {
  if (!uselessOf.has(item)) uselessOf.set(item, findUseless(item));
  return uselessOf.get(item);
}

function findUseless(item) {
  if (item.kind === 'photo' || !item.scan.length) return [];
  const st = study(item);
  const shaky = shakes(item);
  const found = [];
  for (const r of runs(item, (s) => s.bad || s.blurry || shaky(s))) {
    const edge = r.a <= 0.001 || r.b >= item.dur - 0.001;
    const bad = r.list.filter((s) => s.bad).length / r.list.length;
    const why = bad > 0.5 ? most(r.list.map((s) => s.bad)) : 'shaky';
    // In the middle of a clip only what lasts, and is really unusable, goes. At the ends an unsteady
    // start is cut at once, unless it is so long that it must be how the clip is.
    const soft = r.list.filter((s) => s.bad || s.m.sharp < 0.25).length / r.list.length;
    if (edge ? r.b - r.a >= 0.25 && (bad > 0.5 || soft > 0.8 || r.b - r.a <= 5) : r.b - r.a >= 2 && soft > 0.8) found.push({ a: r.a, b: r.b, why });
  }
  // Nothing moves and nothing is heard. A detail that moves in one corner is enough to stay.
  const silent = (a, b) => {
    if (!item.sound?.level.length) return true;
    const l = item.sound.level.slice(Math.round(a / FINE), Math.round(b / FINE));
    const loud = st.voices.filter((v) => v.b > a && v.a < b).reduce((x, v) => x + Math.min(b, v.b) - Math.max(a, v.a), 0);
    return median([...l]) < 0.02 && loud < 0.06 * (b - a);
  };
  const hush = item.sound?.level.length ? 5 : 8;
  const free = (r) => {
    // Voices inside the run divide it.
    const cuts = st.voices.filter((v) => v.talk && v.b > r.a && v.a < r.b);
    const parts = [];
    let p = r.a;
    for (const v of [...cuts, { a: r.b, b: r.b }]) { if (v.a > p) parts.push({ a: p, b: v.a }); p = Math.max(p, v.b); }
    return parts;
  };
  for (const r of runs(item, (s) => s.t > 0 && s.m.peak < 0.012 && !s.bad)) for (const { a, b } of free(r)) {
    if (b - a < hush || !silent(a, b)) continue;
    const start = a <= 0.001 ? 0 : a + 1.5;
    const end = b >= item.dur - 0.001 ? item.dur : b - 1;
    if (start === 0 && end === item.dur) { if (item.dur > PHOTO_SECONDS + 2) found.push({ a: PHOTO_SECONDS, b: item.dur, why: 'still' }); continue; }
    if (end - start >= 1.5) found.push({ a: start, b: end, why: 'still' });
  }

  // Speech is never thrown away, unless it is just a murmur from inside a pocket.
  const spoken = st.voices.filter((v) => v.talk && v.level > st.talkLevel * 0.3);
  const cuts = [];
  for (const f of found.sort((x, y) => x.a - y.a)) {
    let p = f.a;
    const parts = [];
    for (const v of spoken.filter((x) => x.b > f.a && x.a < f.b)) { if (v.a > p) parts.push([p, v.a]); p = Math.max(p, v.b); }
    if (p < f.b) parts.push([p, f.b]);
    for (const [a, b] of parts) {
      // A second further into the useless part is cheap to keep; a second of good film is dear.
      const from = a <= 0.001 ? 0 : bestCut(item, a, a - 1, Math.min(b, a + 3), 3, 1.5);
      const to = b >= item.dur - 0.001 ? item.dur : bestCut(item, b, Math.max(a, b - 3), b + 1, 1.5, 3);
      if (from === null || to === null || to - from < (from === 0 || to === item.dur ? 0.24 : 1)) continue;
      cuts.push({ a: from, b: to, why: f.why });
    }
  }
  return tidy(item, cuts);
}

/** Join removals that touch, and those that leave only a crumb between them. */
function tidy(item, cuts) {
  const out = [];
  for (const c of cuts.sort((x, y) => x.a - y.a)) {
    const last = out.at(-1);
    if (last && c.a <= last.b + 0.001) { if (c.b > last.b) { if (c.b - c.a > last.b - last.a) last.why = c.why; last.b = c.b; } } else out.push({ ...c });
  }
  const st = study(item);
  const crumb = (a, b) => b - a < 0.8 && !st.voices.some((v) => v.talk && v.b > a && v.a < b);
  for (let i = out.length - 1; i > 0; i--) if (crumb(out[i - 1].b, out[i].a)) { out[i - 1].b = out[i].b; out.splice(i, 1); }
  if (out.length && out[0].a > 0.001 && crumb(0, out[0].a)) out[0].a = 0;
  if (out.length && out.at(-1).b < item.dur - 0.001 && crumb(out.at(-1).b, item.dur)) out.at(-1).b = item.dur;
  return out;
}

/** What is left of [0, dur] without `cuts`. */
export function keptSpans(dur, cuts) {
  const out = [];
  let p = 0;
  for (const c of cuts) { if (c.a - p > 0.02) out.push({ a: p, b: c.a }); p = Math.max(p, c.b); }
  if (dur - p > 0.02) out.push({ a: p, b: dur });
  return out;
}

// ---------- whole files that stay out ----------

const talks = (item) => { const t = study(item).voices.filter((v) => v.talk).reduce((a, v) => a + v.b - v.a, 0); return t > Math.min(2, item.dur * 0.2); };

/** How much two sounds rise and fall together, at the best delay within three seconds: 0-1. */
export function soundLikeness(a, b) {
  const env = (item) => {
    const l = item.sound?.level;
    if (!l?.length) return null;
    const e = new Float32Array(Math.floor(l.length / 5));
    for (let i = 0; i < e.length; i++) { let s = 0; for (let k = 0; k < 5; k++) s += l[i * 5 + k]; e[i] = Math.log(s / 5 + 1e-4); }
    return e;
  };
  const x = env(a);
  const y = env(b);
  if (!x || !y) return null;
  let best = 0;
  for (let lag = -30; lag <= 30; lag++) {
    const from = Math.max(0, lag);
    const to = Math.min(x.length, y.length + lag);
    const n = to - from;
    if (n < 0.6 * Math.min(x.length, y.length) || n < 10) continue;
    let mx = 0;
    let my = 0;
    for (let i = from; i < to; i++) { mx += x[i]; my += y[i - lag]; }
    mx /= n; my /= n;
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = from; i < to; i++) { const p = x[i] - mx; const q = y[i - lag] - my; xy += p * q; xx += p * p; yy += q * q; }
    if (xx > 0 && yy > 0) best = Math.max(best, xy / Math.sqrt(xx * yy));
  }
  return best;
}

/**
 * Two takes of the same thing? 'same': surely; 'alike': the picture is the same but people say
 * something else, or say it differently, and only a person can tell.
 */
export function likeness(a, b) {
  const view = (i) => ({ ...i, samples: i.scan });
  if (a.kind !== b.kind || !sameContent(view(a), view(b))) return null;
  if (a.kind === 'photo') return 'same';
  const sound = soundLikeness(a, b);
  if (sound !== null && sound > 0.75) return 'same';
  return talks(a) || talks(b) ? 'alike' : 'same';
}

/** Files to leave out: Map id -> {why, of}; and hints for the doubtful ones: Map id -> other id. */
export function sift(items) {
  const out = new Map();
  const hints = new Map();
  const ok = [];
  for (const i of items) {
    const why = rejectReason({ ...i, samples: i.scan });
    if (why && !(i.kind === 'video' && talks(i))) out.set(i.id, { why }); else ok.push(i);
  }
  // Between two takes the better one stays; if they are equal, the longer.
  const mark = (i) => itemScore({ ...i, samples: i.scan }) - (i.kind === 'video' ? 0.3 * (useless(i).reduce((s, c) => s + c.b - c.a, 0) / i.dur) : 0) + 0.02 * Math.min(1, (i.w * i.h) / 2e6);
  const marks = new Map(ok.map((i) => [i.id, mark(i)]));
  const stay = [];
  for (const i of [...ok].sort((a, b) => marks.get(b.id) - marks.get(a.id) || b.dur - a.dur)) {
    const found = stay.map((s) => [s, likeness(s, i)]).filter(([, l]) => l);
    const same = found.find(([, l]) => l === 'same');
    if (same) out.set(i.id, { why: 'duplicate', of: same[0].id });
    else { stay.push(i); if (found.length) hints.set(i.id, found[0][0].id); }
  }
  // Better an imperfect film than none.
  if (!stay.length) out.clear();
  return { out, hints, desperate: !stay.length && items.length > 0 };
}

// ---------- a wanted length ----------

/** Divide a kept passage where it can be cut: in pauses and rests, every two to six seconds. */
export function units(item, { a, b }) {
  const out = [];
  let p = a;
  while (b - p > 4.5) {
    let t = bestCut(item, p + 3.5, p + 2, Math.min(b - 1.5, p + 6), 0.25, 0.25);
    // Long sentences: go on until they end.
    for (let far = p + 6; t === null && far < b - 1.5; far += 4) t = bestCut(item, far, far, Math.min(b - 1.5, far + 4), 0.2, 0.2);
    if (t === null || t <= p + 0.5) break;
    out.push({ a: p, b: t });
    p = t;
  }
  out.push({ a: p, b });
  return out;
}

/** How much a stretch is worth keeping: 0 to about 1.3. */
export function worth(item, { a, b }) {
  const s = item.scan.filter((x) => x.t >= a - 0.13 && x.t < b);
  const seen = s.length ? s : [nearest(item, (a + b) / 2)];
  const q = mean(seen.map((x) => x.q * (x.bad || x.blurry ? 0.3 : 1)));
  const lively = clamp(mean(seen.map((x) => x.m.motion)) / 0.05, 0, 1);
  const over = (l) => l.reduce((n, v) => n + Math.max(0, Math.min(b, v.b) - Math.max(a, v.a)), 0) / (b - a);
  const { voices } = study(item);
  return 0.55 * q + 0.4 * Math.min(1, over(voices.filter((v) => v.talk)) * 1.3) + 0.15 * lively + 0.15 * Math.min(1, over(voices.filter((v) => !v.talk)));
}

/**
 * Bring the film near `target` seconds by leaving out the weakest stretches, fairly: the more a file
 * has already lost, the dearer the rest of it becomes, and no file disappears.
 * @returns {{cuts: Map<string, {a,b}[]>, photo: number, tight: boolean}}
 */
export function fitTo(list, target) {
  const photos = list.filter((f) => f.item.kind === 'photo').length;
  const files = list.filter((f) => f.item.kind === 'video').map((f) => {
    const u = f.spans.flatMap((s, k) => units(f.item, s).map((x) => ({ ...x, span: k, on: true, v: worth(f.item, x) })));
    return { item: f.item, u, full: u.reduce((n, x) => n + x.b - x.a, 0) };
  });
  const sum = (f) => f.u.reduce((n, x) => n + (x.on ? x.b - x.a : 0), 0);
  const film = files.reduce((n, f) => n + f.full, 0);
  const photo = photos ? clamp((PHOTO_SECONDS * target) / Math.max(target, film + photos * PHOTO_SECONDS), 2, PHOTO_SECONDS) : PHOTO_SECONDS;
  let total = film + photos * photo;
  // Few passages per file: a merge, not a mince.
  const passages = (f) => f.u.filter((x, i) => x.on && (!i || !f.u[i - 1].on || f.u[i - 1].span !== x.span)).length;
  while (total > target + 0.5) {
    let pick = null;
    for (const f of files) {
      if (f.u.filter((x) => x.on).length < 2) continue;
      const share = sum(f) / f.full;
      const most_ = Math.max(1 + Math.floor(f.full / 30), new Set(f.u.map((x) => x.span)).size);
      f.u.forEach((x, i) => {
        if (!x.on) return;
        const len = x.b - x.a;
        const inner = f.u[i - 1]?.on && f.u[i + 1]?.on && f.u[i - 1].span === x.span && f.u[i + 1].span === x.span;
        if (inner && passages(f) >= most_) return;
        const over = Math.max(0, len - (total - target)) / target;
        const cost = x.v + 1.1 * (1 - share) + (inner ? 0.15 : 0) + over * 3;
        if (!pick || cost < pick.cost) pick = { cost, x, len };
      });
    }
    if (!pick || total - pick.len < target * 0.8) break;
    pick.x.on = false;
    total -= pick.len;
  }
  // Still too long: shorten what is left, always at a pause.
  const cuts = new Map(files.map((f) => [f.item.id, f.u.filter((x) => !x.on).map(({ a, b }) => ({ a, b }))]));
  if (total > target * 1.05) {
    const k = Math.max(0.05, (target - photos * photo) / (total - photos * photo));
    for (const f of files) {
      const on = f.u.filter((x) => x.on);
      let spare = sum(f) - Math.max(1.5, sum(f) * k);
      for (const x of on.reverse()) {
        if (spare < 0.4) break;
        const want = Math.max(x.a + 1.5, x.b - spare);
        const t = bestCut(f.item, want, x.a + 1.2, x.b - 0.3, 0.6, 0.6);
        if (t === null) continue;
        cuts.get(f.item.id).push({ a: t, b: x.b });
        spare -= x.b - t;
        total -= x.b - t;
      }
    }
  }
  return { cuts, photo, tight: total > target * 1.15 };
}

// ---------- the film ----------

const keyOf = (id, p) => `${id}|${p.a.toFixed(2)}|${p.b.toFixed(2)}`;

/** The choices of the user about a merge. */
export const newChoices = () => ({ order: null, all: false, target: null, whole: {}, back: [] });

/**
 * Make the merge.
 * @param {object[]} items analysed files
 * @param {object} c choices: order (ids, or null = story order), all (keep everything), target
 *   (seconds or null), whole ({id: 'in'|'out'}), back (keys of restored parts), plain (no dissolves)
 * @returns {{mode, segs, files, duration, target, tight, desperate, fps}}
 */
export function makeMerge(items, c = newChoices(), fps = 30) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const story = storyOrder(items);
  // New files enter a hand-made order next to the file that precedes them in the story.
  const order = c.order ? c.order.filter((id) => byId.has(id)) : story;
  if (c.order) for (const [k, id] of story.entries()) if (!order.includes(id)) order.splice(k ? order.indexOf(story[k - 1]) + 1 : 0, 0, id);
  const { out, hints, desperate } = sift(items);
  const isIn = (id) => c.whole[id] === 'in' || (c.whole[id] !== 'out' && (c.all || !out.has(id)));

  // First what is useless, then, if asked, what does not fit. What the user has put back does not
  // push anything else out.
  const cutsOf = new Map(items.map((i) => [i.id, c.all || c.whole[i.id] === 'in' || desperate ? [] : useless(i)]));
  let photo = PHOTO_SECONDS;
  let tight = false;
  if (c.target && !c.all) {
    const list = order.filter((id) => isIn(id) && c.whole[id] !== 'in').map((id) => ({ item: byId.get(id), spans: keptSpans(byId.get(id).dur, cutsOf.get(id)) }));
    const fit = fitTo(list, c.target);
    ({ photo, tight } = fit);
    for (const [id, l] of fit.cuts) cutsOf.set(id, [...cutsOf.get(id), ...l.sort((x, y) => x.a - y.a).reduce((m, x) => { if (m.length && x.a - m.at(-1).b < 0.001) m.at(-1).b = x.b; else m.push({ ...x, why: 'length' }); return m; }, [])].sort((x, y) => x.a - y.a));
  }

  const files = order.map((id) => {
    const item = byId.get(id);
    const file = { id, on: isIn(id), why: out.get(id)?.why ?? null, of: out.get(id)?.of ?? null, like: hints.get(id) ?? null, by: c.whole[id] ?? null, parts: [], kept: 0 };
    if (item.kind === 'photo') { file.kept = file.on ? photo : 0; return file; }
    let p = 0;
    for (const x of cutsOf.get(id)) {
      if (x.a - p > 0.02) file.parts.push({ a: p, b: x.a, on: true });
      const key = keyOf(id, x);
      const back = c.back.includes(key);
      file.parts.push({ a: x.a, b: x.b, on: back, why: x.why, key, back });
      p = x.b;
    }
    if (item.dur - p > 0.02) file.parts.push({ a: p, b: item.dur, on: true });
    file.kept = file.on ? file.parts.reduce((n, x) => n + (x.on ? x.b - x.a : 0), 0) : 0;
    return file;
  });

  const segs = [];
  const tones = tonesOf(files.filter((f) => f.on).map((f) => byId.get(f.id)));
  for (const f of files) {
    if (!f.on) continue;
    const item = byId.get(f.id);
    if (item.kind === 'photo') { segs.push({ id: `${f.id}-p`, item: f.id, kind: 'photo', src: 0, dur: Math.round(photo * fps) / fps }); continue; }
    // Neighbouring parts that stay are one passage: no needless cut.
    const pass = f.parts.filter((x) => x.on).reduce((l, x) => { if (l.length && x.a - l.at(-1).b < 0.021) l.at(-1).b = x.b; else l.push({ a: x.a, b: x.b }); return l; }, []);
    const gain = gainOf(item, pass);
    for (const x of pass) {
      const src = onFrame(item, x.a);
      const n = Math.round((x.b - src) * fps + 0.01);
      // Whole frames, without stepping on the word that comes next.
      const frames = [n, n - 1, n + 1].find((k) => isSafeCut(item, src + k / fps)) ?? n;
      segs.push({ id: `${f.id}-${x.a.toFixed(2)}`, item: f.id, kind: 'video', src, dur: Math.max(2, frames) / fps, gain });
    }
  }

  let t = 0;
  segs.forEach((s, i) => {
    const item = byId.get(s.item);
    const prev = segs[i - 1];
    s.trans = !c.plain && prev && prev.item !== s.item && changesPlace(byId.get(prev.item), prev, item, s) ? 'fade' : 'cut';
    s.tdur = s.trans === 'fade' ? Math.round(Math.min(DISSOLVE, prev.dur / 3, s.dur / 3) * fps) / fps : 0;
    // During a dissolve the two passages overlap, so neither shows anything that was left out.
    s.start = Math.round((t - s.tdur) * fps) / fps;
    s.lead = 0;
    s.speed = 1;
    s.dir = 0;
    s.kb = { zoom: i % 2 ? -1 : 1, dx: 0.4, dy: 0 };
    s.tone = tones.get(s.item);
    const inside = item.kind === 'photo' ? item.scan : item.scan.filter((x) => x.t >= s.src - 0.13 && x.t <= s.src + s.dur + 0.13);
    const seen = inside.length ? inside : item.scan;
    s.fx = mean(seen.map((x) => x.m.fx));
    s.fy = mean(seen.map((x) => x.m.fy));
    t = s.start + s.dur;
  });
  const talk = segs.flatMap((s) => (s.kind === 'photo' ? [] : study(byId.get(s.item)).voices
    .filter((v) => v.talk && v.b > s.src && v.a < s.src + s.dur)
    .map((v) => ({ a: s.start + Math.max(0, v.a - s.src), b: s.start + Math.min(s.dur, v.b - s.src) }))))
    .sort((a, b) => a.a - b.a)
    // The music does not come up between two sentences.
    .reduce((l, v) => { if (l.length && v.a - l.at(-1).b < 1.6) l.at(-1).b = Math.max(l.at(-1).b, v.b); else l.push({ ...v }); return l; }, []);
  return { mode: 'merge', segs, files, talk, duration: Math.round(t * fps) / fps, target: c.target, all: c.all, tight, desperate, fps };
}

/** Start exactly on a picture of the clip: otherwise it would show up to a frame later than its sound. */
function onFrame(item, t) {
  const r = Math.round(t * item.fps) / item.fps;
  return Number.isFinite(r) && isSafeCut(item, r) ? r : t;
}

/** Does the film move to another place or time between these two passages? */
function changesPlace(a, x, b, y) {
  const ta = shotAt(a);
  const tb = shotAt(b);
  if (ta !== null && tb !== null) return Math.abs(tb - (ta + a.dur * 1000)) > 20 * MINUTE;
  const end = nearest(a, x.src + x.dur);
  const start = nearest(b, y.src);
  return !!end && !!start && sigDistance(end.m.sig, start.m.sig) > 1;
}

/** Volume that brings a file to a common loudness, without lifting mere background noise. */
export function gainOf(item, spans) {
  if (!item.sound?.power.length) return 1;
  const l = loudness(item.sound.power, spans);
  if (!Number.isFinite(l)) return 1;
  return 10 ** (clamp(-17 - l, -20, talks(item) ? 16 : 6) / 20);
}

/**
 * Small corrections [r, g, b] that bring files closer: exposure towards the middle of the film, and
 * colour cast towards the clips shot in the same minutes. Never enough to spoil a sunset.
 */
export function tonesOf(items) {
  const look = items.map((i) => {
    const s = i.scan.filter((x) => !x.bad);
    const l = s.length ? s : i.scan;
    const c = (k) => mean(l.map((x) => { let n = 0; for (let j = k; j < x.m.sig.c.length; j += 2) n += x.m.sig.c[j]; return n / (x.m.sig.c.length / 2); }));
    return { id: i.id, t: shotAt(i), luma: mean(l.map((x) => x.m.luma)), cb: c(0), cr: c(1) };
  });
  const mid = median(look.map((l) => l.luma));
  return new Map(look.map((l) => {
    if (look.length < 2) return [l.id, null];
    const g = clamp((mid / Math.max(0.02, l.luma)) ** 0.4, 0.88, 1.18);
    const near = look.filter((o) => o.t !== null && l.t !== null && Math.abs(o.t - l.t) < 15 * MINUTE);
    const base = Math.max(20, l.luma * 255);
    const shift = (k, f) => clamp(1 + (0.3 * (mean(near.map((o) => o[k])) - l[k])) / f / base, 0.95, 1.05);
    const tone = near.length > 1 ? [g * shift('cr', 0.713), g, g * shift('cb', 0.564)] : [g, g, g];
    return [l.id, tone.every((x) => Math.abs(x - 1) < 0.012) ? null : tone];
  }));
}

/** Shape and frame rate that suit most of the material. */
export function naturalShape(items, files) {
  const kept = new Map(files.map((f) => [f.id, f.kept]));
  const sum = (f) => items.filter(f).reduce((n, i) => n + (kept.get(i.id) || 0), 0);
  const tall = sum((i) => i.w / i.h < 0.85);
  const wide = sum((i) => i.w / i.h > 1.18);
  const rate = (r) => sum((i) => i.kind === 'video' && r.some((x) => Math.abs((i.fps || 30) - x) < 0.6));
  const p24 = rate([24]);
  const p25 = rate([25, 50]);
  const rest = sum((i) => i.kind === 'video') - p24 - p25;
  return {
    format: !tall && !wide && items.length ? '1:1' : tall > wide ? '9:16' : '16:9',
    fps: p24 > p25 && p24 > rest ? 24 : p25 > rest ? 25 : 30,
  };
}
