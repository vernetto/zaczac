// The automatic editor: which moments go in, in what order, for how long and with which transition.
// Pure and deterministic: same material + same seed = same montage.
//
// An "item" is an analysed photo or video:
//   { id, kind: 'photo'|'video', dur, date, samples: [{t, m, q, blurry, bad, cut, speech, loud}] }
// where m are the metrics of metrics.js, q the 0-1 quality and `cut` marks a scene change.
import { rng, clamp, mean, median } from './util.js';
import { sigDistance } from './metrics.js';

/** cut = seconds per moment that the style aims for. */
export const STYLES = {
  party: { cut: 1.15, min: 0.42, max: 2.2, photoMax: 2.2, order: 'mix', lively: 0.5, talk: 0, look: 'vivid', music: 'sparks', pulse: 1, balance: 0.85, trans: { cut: 5, zoom: 3, flash: 2, zac: 2, slide: 1 } },
  travel: { cut: 1.9, min: 0.7, max: 3.6, photoMax: 3.2, order: 'time', lively: 0.3, talk: 0.05, look: 'golden', music: 'compass', pulse: 0.35, balance: 0.75, trans: { cut: 4, slide: 3, zac: 3, zoom: 1, fade: 1 } },
  memories: { cut: 3.1, min: 1.4, max: 5, photoMax: 4.6, order: 'time', lively: 0.05, talk: 0.1, look: 'film', music: 'polaroid', pulse: 0, balance: 0.7, trans: { fade: 6, cut: 1, dip: 1 } },
  cinema: { cut: 2.6, min: 1.2, max: 5, photoMax: 4.4, order: 'time', lively: 0.2, talk: 0.05, look: 'cinema', music: 'horizon', pulse: 0, balance: 0.8, trans: { cut: 4, fade: 3, dip: 2 } },
  story: { cut: 3.4, min: 1.4, max: 6, photoMax: 4, order: 'time', lively: 0.1, talk: 0.55, look: 'natural', music: 'notebook', pulse: 0, balance: 0.4, trans: { cut: 7, fade: 2 } },
};

const DUP_ACROSS = 0.2;

/** Why an item should stay out, or null. */
export function rejectReason(item) {
  const s = item.samples;
  if (!s.length) return 'unreadable';
  const share = (f) => s.filter(f).length / s.length;
  // Videos have many frames: they stay out only if nearly nothing is usable.
  const lim = item.kind === 'photo' ? 0.5 : 0.85;
  if (share((x) => x.bad === 'dark') >= lim) return 'dark';
  if (share((x) => x.bad === 'burnt') >= lim) return 'burnt';
  if (share((x) => x.bad === 'empty') >= lim) return 'empty';
  if (share((x) => x.blurry) >= lim) return 'blurry';
  if (share((x) => x.bad || x.blurry) >= lim) return 'blurry';
  return null;
}

export function itemScore(item) {
  if (!item.samples.length) return 0;
  const q = item.samples.map((s) => s.q * (s.bad || s.blurry ? 0.3 : 1)).sort((a, b) => b - a);
  return mean(q.slice(0, Math.max(1, Math.ceil(q.length * 0.4))));
}

const reps = (item) => {
  const good = item.samples.filter((s) => !s.bad);
  const src = good.length ? good : item.samples;
  const k = Math.min(5, src.length);
  return Array.from({ length: k }, (_, i) => src[Math.floor(((i + 0.5) * src.length) / k)]);
};

export function sameContent(a, b) {
  if (a.kind === 'video' && b.kind === 'video' && Math.abs(a.dur - b.dur) > 0.25 * Math.max(a.dur, b.dur)) return false;
  const ra = reps(a);
  const rb = reps(b);
  if (!ra.length || !rb.length) return false;
  const [few, many] = ra.length <= rb.length ? [ra, b.samples] : [rb, a.samples];
  const near = few.filter((x) => many.some((y) => sigDistance(x.m.sig, y.m.sig) < DUP_ACROSS)).length;
  return near / few.length >= 0.8;
}

/** Split the material into usable items and rejects ({item, why}). */
export function triage(items) {
  const rejected = [];
  let kept = [];
  for (const item of items) {
    const why = rejectReason(item);
    if (why) rejected.push({ id: item.id, why });
    else kept.push(item);
  }
  const ranked = [...kept].sort((a, b) => itemScore(b) - itemScore(a));
  const unique = [];
  for (const item of ranked) {
    if (unique.some((u) => sameContent(u, item))) rejected.push({ id: item.id, why: 'duplicate' });
    else unique.push(item);
  }
  kept = items.filter((i) => unique.includes(i));
  // Better a film with imperfect shots than no film.
  if (!kept.length) {
    const usable = items.filter((i) => i.samples.length);
    return { kept: usable, rejected: rejected.filter((r) => !usable.some((u) => u.id === r.id)), desperate: usable.length > 0 };
  }
  return { kept, rejected, desperate: false };
}

/** Score of the window [t, t+len) of a video. */
export function windowScore(item, t, len, style) {
  const S = STYLES[style];
  let n = 0;
  let q = 0;
  let worst = 1;
  let motion = 0;
  let talk = 0;
  for (const s of item.samples) {
    if (s.t < t - 0.13) continue;
    if (s.t > t + len + 0.05) break;
    // Never run across a scene change that is inside the clip.
    if (s.cut && s.t > t + 0.05 && s.t < t + len) return -1;
    const v = s.q * (s.bad ? 0.1 : s.blurry ? 0.35 : 1);
    q += v;
    worst = Math.min(worst, v);
    motion += s.m.motion;
    talk += s.speech || 0;
    n++;
  }
  if (!n) return -1;
  motion /= n;
  const lively = clamp(motion / 0.06, 0, 1);
  const shaky = clamp((motion - 0.16) / 0.12, 0, 1);
  return 0.65 * (q / n) + 0.35 * worst + S.lively * 0.35 * lively - 0.35 * shaky + S.talk * (talk / n);
}

/** Longest stretch of a video, in seconds, that is sharp, well lit and without scene changes. */
export function goodRun(item) {
  let best = 0;
  let from = null;
  let last = 0;
  for (const s of item.samples) {
    const ok = !s.bad && !s.blurry;
    if (from !== null && (!ok || s.cut || s.t - last > 0.4)) from = null;
    if (ok) { from ??= s.t; best = Math.max(best, s.t - from + 0.25); }
    last = s.t;
  }
  return Math.min(best, item.dur);
}

const badShare = (item, t, len) => {
  const inside = item.samples.filter((s) => s.t > t - 0.13 && s.t < t + len);
  return inside.filter((s) => s.bad || s.blurry).length / Math.max(1, inside.length);
};

/** Stretches of a video without bad frames or scene changes: [{t, len}]. */
export function goodSpans(item) {
  const out = [];
  let last = null;
  for (const s of item.samples) {
    if (s.bad || s.blurry) { last = null; continue; }
    if (!last || s.cut || s.t - last.t - last.len > 0.15) out.push((last = { t: s.t, len: 0 }));
    last.len = Math.min(s.t + 0.25, item.dur) - last.t;
  }
  return out.length ? out : [{ t: 0, len: item.dur }];
}

/** Spread moments of the given lengths over the good stretches, in order of time. */
export function layInOrder(item, lens) {
  const need = Math.min(...lens);
  let spans = goodSpans(item).filter((s) => s.len >= need * 0.9);
  if (!spans.length) spans = [goodSpans(item).reduce((a, b) => (b.len > a.len ? b : a))];
  const total = spans.reduce((a, s) => a + s.len, 0);
  const slack = (total - lens.reduce((a, b) => a + b, 0)) / lens.length;
  let p = Math.max(0, slack / 2);
  return lens.map((len) => {
    // From "good time" to clip time, staying inside one stretch where it is long enough.
    let q = clamp(p, 0, Math.max(0, total - len));
    let k = 0;
    while (k < spans.length - 1 && q >= spans[k].len) q -= spans[k++].len;
    if (q + len > spans[k].len) {
      const next = spans.findIndex((s, i) => i > k && s.len >= len);
      if (spans[k].len >= len) q = spans[k].len - len;
      else if (next >= 0) { k = next; q = 0; } else q = 0;
    }
    p += len + slack;
    return { t: clamp(spans[k].t + q, 0, item.dur) };
  });
}

/** The ranges of a video that were analysed (long clips are sampled in blocks). */
function windows(item, len) {
  const out = [];
  const last = Math.max(0, item.dur - len);
  for (const s of item.samples) {
    if (s.t > last + 0.01) break;
    out.push(Math.min(s.t, last));
  }
  if (!out.length) out.push(0);
  return out;
}

const overlap = (a, la, b, lb) => Math.max(0, Math.min(a + la, b + lb) - Math.max(a, b));

/** Best window of `len` seconds that does not overlap `used` ([{t, len}]). */
export function bestWindow(item, len, style, used = [], jitter = () => 0) {
  if (item.dur <= len) return used.length ? null : { t: 0, score: windowScore(item, 0, item.dur, style) };
  let best = null;
  for (const t of windows(item, len)) {
    if (used.some((u) => overlap(t, len, u.t, u.len) > 0.02)) continue;
    let v = windowScore(item, t, len, style);
    // The very first and last instants often show the phone being raised or put away.
    if (t < 0.3 && item.dur > len + 1) v -= 0.08;
    if (t + len > item.dur - 0.3 && item.dur > len + 1) v -= 0.08;
    // Prefer places far from those already chosen.
    for (const u of used) v -= 0.12 * Math.exp(-Math.abs(t - u.t) / 3);
    v += jitter() * 0.14;
    if (!best || v > best.score) best = { t, score: v };
  }
  return best;
}

/** How many moments of `len` seconds an item can give. */
const capacity = (item, len) => (item.kind === 'photo' ? 1 : Math.max(1, Math.floor((usable(item) + 0.05) / len)));

/** Seconds of a video worth showing. */
export function usable(item) {
  const good = item.samples.filter((s) => !s.bad && !s.blurry).length / Math.max(1, item.samples.length);
  // If nearly all is bad, the clip is here because there was nothing better: use it anyway.
  return good < 0.1 ? item.dur : item.dur * good;
}

/** Divide the film in moments, in beats, always filling whole bars. */
export function makeSlots(totalBeats, grid, style, rand) {
  const S = STYLES[style];
  const slots = [];
  const bars = Math.max(1, Math.round(totalBeats / 4));
  const mid = median(grid.energy.slice(0, totalBeats));
  const splits = [[4], [2, 2], [2, 1, 1], [1, 1, 2], [1, 1, 1, 1]];
  let carry = 0;
  for (let b = 0; b < bars; b++) {
    const e = mean(grid.energy.slice(b * 4, b * 4 + 4));
    // More energy = faster cuts.
    const want = clamp(S.cut * (1 + 0.9 * (mid - e)) * (0.85 + 0.3 * rand()), S.min, S.max);
    const barLen = 4 * grid.period;
    if (b === bars - 1 && !carry) { slots.push(4); break; }
    if (!carry && b < bars - 2 && b % 2 === 0 && want > barLen * 1.4 && barLen * 2 <= S.max * 1.15) {
      slots.push(8);
      carry = 1;
      continue;
    }
    if (carry) { carry = 0; continue; }
    let options = splits.filter((s) => Math.min(...s) * grid.period >= S.min * 0.95);
    if (!options.length) options = [[4]];
    options = options.map((s) => ({ s, d: Math.abs(Math.log(barLen / s.length / want)) + rand() * 0.25 }));
    options.sort((x, y) => x.d - y.d);
    slots.push(...options[0].s);
  }
  return slots;
}

function shortenSlots(slots, n, rand) {
  // Too many moments for the material: join the shortest neighbours.
  const out = [...slots];
  while (out.length > n && out.length > 1) {
    let at = 0;
    let best = Infinity;
    for (let i = 0; i + 1 < out.length; i++) {
      const v = out[i] + out[i + 1] + rand() * 0.5;
      if (v < best) { best = v; at = i; }
    }
    out.splice(at, 2, out[at] + out[at + 1]);
  }
  return out;
}

/**
 * Make a montage.
 * @param {object} o
 * @param {object[]} o.items analysed items
 * @param {{times:number[], energy:number[], period:number}} o.grid beats of the music, in film time
 * @param {number} o.target wanted length in seconds
 * @param {string} o.style key of STYLES
 * @param {number} o.seed 1 = first version; another number = another version
 */
export function makePlan({ items, grid, target, style, seed = 1 }) {
  const S = STYLES[style];
  const rand = rng(seed * 7717 + 13);
  const { kept, rejected, desperate } = triage(items);
  if (!kept.length) return { segs: [], rejected, duration: 0, short: true, desperate };
  const jitter = seed === 1 ? () => 0 : () => rand() - 0.5;

  // How much film can this material really fill?
  const room = kept.reduce((a, i) => a + (i.kind === 'photo' ? S.photoMax : Math.max(1, usable(i))), 0);
  const goal = Math.min(target, room);
  let bars = Math.max(1, Math.round(goal / (4 * grid.period)));
  while (bars > 1 && bars * 4 * grid.period > room * 1.15) bars--;
  let slots = makeSlots(bars * 4, grid, style, rand);

  // One moment for each item first (the best ones, if they are too many), then more from the
  // items that have more good material.
  const avg = () => (bars * 4 * grid.period) / slots.length;
  const score = new Map(kept.map((i) => [i.id, itemScore(i) + jitter() * 0.25]));
  const share = () => {
    const count = new Map(kept.map((i) => [i.id, 0]));
    const cap = new Map(kept.map((i) => [i.id, capacity(i, avg() * 1.15)]));
    let left = slots.length;
    while (left > 0) {
      let pick = null;
      let best = -Infinity;
      for (const i of kept) {
        const c = count.get(i.id);
        if (c >= cap.get(i.id)) continue;
        const v = c === 0 ? 10 + score.get(i.id) : score.get(i.id) * 0.72 ** c;
        if (v > best) { best = v; pick = i; }
      }
      if (!pick) break;
      count.set(pick.id, count.get(pick.id) + 1);
      left--;
    }
    return { count, left };
  };
  let { count, left } = share();
  while (left > 0 && slots.length > 1) {
    if (avg() > S.cut * 1.6 && bars > 1) {
      // Joining further would make endless moments: a shorter film is better.
      bars--;
      slots = makeSlots(bars * 4, grid, style, rand);
      ({ count, left } = share());
      continue;
    }
    slots = shortenSlots(slots, slots.length - 1, rand);
    ({ count, left } = share());
  }

  // Order of the items.
  let seq = [];
  const byTime = [...kept].sort((a, b) => (a.date || 0) - (b.date || 0) || items.indexOf(a) - items.indexOf(b));
  for (const i of byTime) for (let k = 0; k < count.get(i.id); k++) seq.push(i);
  if (S.order === 'mix' || seed % 3 === 0) {
    seq = shuffle(seq, rand);
    // Open with something strong.
    const strong = seq.reduce((a, b, i) => (score.get(b.id) > score.get(seq[a].id) ? i : a), 0);
    [seq[0], seq[strong]] = [seq[strong], seq[0]];
  }
  seq = spread(seq);

  // Long moments go to the clips that have a long good stretch, short ones to photos and to clips
  // that are good only for an instant.
  const len = (b) => b * grid.period;
  const limit = seq.map((i) => (i.kind === 'photo' ? S.photoMax : goodRun(i)) + 0.1);
  for (let i = 0; i < seq.length; i++) {
    if (len(slots[i]) <= limit[i]) continue;
    const j = seq.findIndex((_, k) => slots[k] < slots[i] && len(slots[k]) <= limit[i] && len(slots[i]) <= limit[k]);
    if (j >= 0) [slots[i], slots[j]] = [slots[j], slots[i]];
  }

  // Choose the windows inside each video.
  const segs = slots.map((beats, i) => ({ id: `s${seed}-${i}`, item: seq[i].id, kind: seq[i].kind, beats, src: 0, speed: 1 }));
  for (const item of kept) {
    if (item.kind === 'photo') continue;
    const mine = segs.filter((s) => s.item === item.id);
    if (!mine.length) continue;
    // More film than good material: trim the longest moments, a beat at a time, rather than repeat.
    const good = Math.max(1, goodSpans(item).reduce((a, s) => a + s.len, 0));
    while (mine.reduce((a, s) => a + len(s.beats), 0) > good + 0.25) {
      const longest = mine.reduce((a, b) => (b.beats > a.beats ? b : a));
      if (longest.beats < 2 || len(longest.beats - 1) < S.min) break;
      longest.beats--;
    }
    const need = Math.max(...mine.map((s) => len(s.beats)));
    let used = [];
    for (let k = 0; k < mine.length; k++) {
      const w = bestWindow(item, need, style, used, jitter);
      if (!w || badShare(item, w.t, need) > 0.25) { used = null; break; }
      used.push({ t: w.t, len: need });
    }
    // The clip is too full for free choice: lay the moments one after the other on its good parts.
    if (!used) used = layInOrder(item, mine.map((s) => len(s.beats)));
    used.sort((a, b) => a.t - b.t);
    mine.forEach((s, k) => { s.src = used[k].t; });
  }

  const plan = { segs, rejected, desperate, seed, style, short: bars * 4 * grid.period < target - 3 * grid.period };
  transitions(plan, rand);
  return layout(plan, grid, items);
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Avoid two consecutive moments from the same clip where a swap with a near neighbour fixes it. */
function spread(seq) {
  const a = [...seq];
  for (let i = 1; i < a.length; i++) {
    if (a[i] !== a[i - 1]) continue;
    for (let d = 1; d < a.length; d++) {
      const fwd = i + d;
      if (fwd < a.length && a[fwd] !== a[i]) { const [x] = a.splice(fwd, 1); a.splice(i, 0, x); break; }
      const bwd = i - 1 - d;
      if (bwd > 0 && a[bwd] !== a[i] && a[bwd - 1] !== a[i]) { const [x] = a.splice(i, 1); a.splice(bwd, 0, x); break; }
    }
  }
  return a;
}

function transitions(plan, rand) {
  const S = STYLES[plan.style];
  const bag = Object.entries(S.trans);
  const total = bag.reduce((a, [, w]) => a + w, 0);
  let sinceFlash = 9;
  plan.segs.forEach((s, i) => {
    let r = rand() * total;
    let type = 'cut';
    for (const [k, w] of bag) { r -= w; if (r <= 0) { type = k; break; } }
    // Few flashes, and never close together: they are tiring, and unsafe for some people.
    if (type === 'flash' && sinceFlash < 4) type = 'cut';
    sinceFlash = type === 'flash' ? 0 : sinceFlash + 1;
    s.trans = i ? type : 'cut';
    s.dir = Math.floor(rand() * 4);
    s.kb = { zoom: rand() < 0.5 ? 1 : -1, dx: rand() * 2 - 1, dy: rand() * 2 - 1 };
  });
}

const TRANS_LEN = { cut: 0, fade: 0.7, dip: 0.6, slide: 0.36, zoom: 0.34, zac: 0.42, flash: 0.32 };

/**
 * Times of every moment on the beat grid. Called again after each manual change, so cuts always
 * stay on the beat.
 */
export function layout(plan, grid, items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  let beat = 0;
  const at = (b) => grid.times[b] ?? grid.times[grid.times.length - 1] + (b - grid.times.length + 1) * grid.period;
  const segs = plan.segs.map((s) => {
    const start = at(beat);
    beat += s.beats;
    return { ...s, start, dur: at(beat) - start };
  });
  segs.forEach((s, i) => {
    const prev = segs[i - 1];
    if (!prev) s.trans = 'cut';
    const max = prev ? 0.45 * Math.min(prev.dur, s.dur) : 0;
    s.tdur = Math.min(TRANS_LEN[s.trans] ?? 0, max);
    // Soft transitions sit across the beat; sharp ones start on it.
    s.lead = ['fade', 'dip', 'slide', 'zac'].includes(s.trans) ? s.tdur / 2 : 0;
    const item = byId.get(s.item);
    if (item?.kind === 'video') {
      s.speed = item.dur < s.dur ? clamp(item.dur / s.dur, 0.5, 1) : 1;
      s.src = clamp(s.src, 0, Math.max(0, item.dur - s.dur * s.speed));
      const inside = item.samples.filter((x) => x.t >= s.src - 0.13 && x.t <= s.src + s.dur + 0.13);
      const seen = inside.length ? inside : item.samples;
      s.fx = mean(seen.map((x) => x.m.fx));
      s.fy = mean(seen.map((x) => x.m.fy));
      s.luma = mean(seen.map((x) => x.m.luma));
      s.speech = mean(seen.map((x) => x.speech || 0)) > 0.4;
    } else if (item?.samples.length) {
      const m = item.samples[0].m;
      Object.assign(s, { fx: m.fx, fy: m.fy, luma: m.luma, speech: false });
    }
  });
  return { ...plan, segs, beats: beat, duration: at(beat) };
}

/** Moments that could replace segment `index`: unused first, best first. */
export function alternatives(plan, index, items, max = 18) {
  const cur = plan.segs[index];
  const out = [];
  for (const item of items) {
    if (!item.samples.length) continue;
    const used = plan.segs.filter((s) => s.item === item.id).map((s) => ({ t: s.src, len: s.dur }));
    if (item.kind === 'photo') {
      if (item.id !== cur.item) out.push({ item: item.id, kind: 'photo', src: 0, score: itemScore(item) - (used.length ? 0.6 : 0), used: used.length > 0 });
      continue;
    }
    const mine = [...used];
    for (let k = 0; k < 4; k++) {
      const w = bestWindow(item, cur.dur, plan.style, mine);
      if (!w) break;
      out.push({ item: item.id, kind: 'video', src: w.t, score: w.score - k * 0.05, used: false });
      mine.push({ t: w.t, len: cur.dur });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}
