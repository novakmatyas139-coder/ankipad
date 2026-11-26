// Spaced-repetition scheduler: Anki-style SM-2 (v3 behaviour) with optional FSRS-5.
// Card state:
//   type: 0 new, 1 learning, 2 review, 3 relearning
//   due:  new -> position; learning/relearning -> epoch ms; review -> day number
//   left: remaining learning steps, ivl: days, factor: permille (2500 = 250 %)

export const DEFAULT_CONF = {
  id: 1,
  name: 'Výchozí',
  new: { perDay: 20, delays: [1, 10], ints: [1, 4], initialFactor: 2500 },
  lapse: { delays: [10], mult: 0, minInt: 1, leechFails: 8, leechAction: 1 },
  rev: { perDay: 200, ease4: 1.3, ivlFct: 1, maxIvl: 36500, hardFactor: 1.2 },
  desiredRetention: 0.9,
};

export function normalizeConf(c) {
  const d = DEFAULT_CONF;
  const out = {
    id: c.id, name: c.name || d.name,
    new: { ...d.new, ...(c.new || {}) },
    lapse: { ...d.lapse, ...(c.lapse || {}) },
    rev: { ...d.rev, ...(c.rev || {}) },
    desiredRetention: c.desiredRetention || d.desiredRetention,
  };
  out.new.delays = (out.new.delays || []).filter((x) => x > 0);
  out.lapse.delays = (out.lapse.delays || []).filter((x) => x > 0);
  if (!Array.isArray(out.new.ints) || out.new.ints.length < 2) out.new.ints = d.new.ints.slice();
  out.lapse.mult = Math.max(0, Math.min(1, out.lapse.mult ?? 0));
  return out;
}

// ---------- time ----------
export function dayNum(ms, rollover = 4) {
  const d = new Date(ms - rollover * 3600000);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
}
export function dayStartMs(day, rollover = 4) {
  const d = new Date(day * 86400000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), rollover).getTime();
}

// ---------- helpers ----------
function seededRandom(seed) {
  // mulberry32
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function fuzzBounds(ivl) {
  if (ivl < 2.5) return [ivl, ivl];
  let delta = 1;
  for (const [start, end, f] of [[2.5, 7, 0.15], [7, 20, 0.1], [20, Infinity, 0.05]]) {
    delta += f * Math.max(Math.min(ivl, end) - start, 0);
  }
  return [Math.max(2, Math.round(ivl - delta)), Math.round(ivl + delta)];
}

function fuzz(ivl, card, maxIvl) {
  const [lo, hi] = fuzzBounds(ivl);
  const r = seededRandom((card.id % 2147483647) + card.reps * 7919);
  const v = Math.floor(lo + r * (1 + hi - lo));
  return Math.max(1, Math.min(v, maxIvl));
}

function learnDue(now, today, minutes, rollover) {
  if (minutes >= 1440) return dayStartMs(today + Math.round(minutes / 1440), rollover);
  return now + Math.round(minutes * 60000);
}

function hardDelay(steps, idx) {
  if (idx === 0) {
    if (steps.length > 1) return (steps[0] + steps[1]) / 2;
    return Math.min(steps[0] * 1.5, steps[0] + 1440);
  }
  return steps[idx];
}

// ---------- FSRS-5 ----------
export const FSRS_DEFAULT_W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const DECAY = -0.5;
const FACTOR = 19 / 81;
const clampD = (d) => Math.min(10, Math.max(1, d));

const fsrs = {
  retrievability: (t, s) => Math.pow(1 + FACTOR * t / s, DECAY),
  initS: (w, g) => Math.max(0.1, w[g - 1]),
  initD: (w, g) => clampD(w[4] - Math.exp(w[5] * (g - 1)) + 1),
  nextD(w, d, g) {
    const delta = -w[6] * (g - 3);
    const dp = d + delta * (10 - d) / 9;
    const d0easy = w[4] - Math.exp(w[5] * 3) + 1;
    return clampD(w[7] * d0easy + (1 - w[7]) * dp);
  },
  recallS(w, d, s, r, g) {
    const hard = g === 2 ? w[15] : 1;
    const easy = g === 4 ? w[16] : 1;
    return s * (Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp(w[10] * (1 - r)) - 1) * hard * easy + 1);
  },
  forgetS(w, d, s, r) {
    const v = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp(w[14] * (1 - r));
    return Math.min(v, s);
  },
  shortS: (w, s, g) => s * Math.exp(w[17] * (g - 3 + w[18])),
  interval: (s, ret) => (s / FACTOR) * (Math.pow(ret, 1 / DECAY) - 1),
};

function memoryAfter(card, g, today, w, rollover) {
  let mem = card.fsrs;
  if (!mem && card.type === 2) mem = { s: Math.max(card.ivl, 1), d: 5 }; // approximate from SM-2
  if (!mem) return { s: fsrs.initS(w, g), d: fsrs.initD(w, g) };
  const last = card.lastReview ? dayNum(card.lastReview, rollover) : (card.type === 2 ? card.due - card.ivl : today);
  const elapsed = Math.max(0, today - last);
  let s;
  if (elapsed === 0) s = fsrs.shortS(w, mem.s, g);
  else {
    const r = fsrs.retrievability(elapsed, mem.s);
    s = g === 1 ? fsrs.forgetS(w, mem.d, mem.s, r) : fsrs.recallS(w, mem.d, mem.s, r, g);
  }
  return { s: Math.max(0.1, Math.min(s, 36500)), d: fsrs.nextD(w, mem.d, g) };
}

// ---------- core ----------
// ctx: { now, today, conf, rollover, useFsrs, w }
// Returns { card, log, leech }
export function answerCard(card0, ease, ctx) {
  const { now, today, rollover } = ctx;
  const conf = ctx.conf;
  const card = { ...card0 };
  const w = ctx.w || FSRS_DEFAULT_W;
  const maxIvl = conf.rev.maxIvl || 36500;
  const lastIvl = card.type === 2 ? card.ivl : (card.type === 0 ? 0 : -Math.round((card.due - now) / 1000));
  const logType = card.type === 0 ? 0 : card.type === 1 ? 0 : card.type === 2 ? 1 : 2;
  let leech = false;

  let mem = null;
  if (ctx.useFsrs) mem = memoryAfter(card0, ease, today, w, rollover);
  const fsrsIvl = (m) => Math.max(1, Math.min(maxIvl, Math.round(fsrs.interval(m.s, conf.desiredRetention || 0.9))));

  const graduate = (easy) => {
    let ivl;
    if (ctx.useFsrs) {
      ivl = fsrsIvl(mem);
      if (easy) ivl = Math.max(ivl, (card.type === 3 ? card.ivl : conf.new.ints[0]) + 1);
    } else if (card.type === 3) {
      ivl = Math.max(conf.lapse.minInt || 1, card.ivl + (easy ? 1 : 0));
    } else {
      ivl = easy ? conf.new.ints[1] : conf.new.ints[0];
    }
    ivl = Math.max(1, Math.min(ivl, maxIvl));
    if (card.type !== 3) card.factor = conf.new.initialFactor || 2500;
    card.type = 2;
    card.ivl = ivl;
    card.due = today + ivl;
    card.left = 0;
  };

  if (card.type === 0 || card.type === 1 || card.type === 3) {
    const relearn = card.type === 3;
    const steps = relearn ? conf.lapse.delays : conf.new.delays;
    if (card.type === 0) { card.type = 1; card.left = steps.length; }
    const idx = Math.max(0, Math.min(steps.length - 1, steps.length - card.left));
    if (!steps.length) {
      graduate(ease === 4);
    } else if (ease === 1) {
      card.left = steps.length;
      card.due = learnDue(now, today, steps[0], rollover);
    } else if (ease === 2) {
      card.due = learnDue(now, today, hardDelay(steps, idx), rollover);
    } else if (ease === 3) {
      if (idx + 1 >= steps.length) graduate(false);
      else {
        card.left = steps.length - (idx + 1);
        card.due = learnDue(now, today, steps[idx + 1], rollover);
      }
    } else {
      graduate(true);
    }
  } else {
    // review card
    const delay = Math.max(0, today - card.due);
    const fac = card.factor / 1000;
    const fct = conf.rev.ivlFct || 1;
    if (ease === 1) {
      card.lapses += 1;
      card.factor = Math.max(1300, card.factor - 200);
      let newIvl;
      if (ctx.useFsrs) newIvl = fsrsIvl(mem);
      else newIvl = Math.round(card.ivl * conf.lapse.mult);
      newIvl = Math.max(conf.lapse.minInt || 1, Math.min(newIvl, maxIvl));
      card.ivl = newIvl;
      const lf = conf.lapse.leechFails || 0;
      if (lf && card.lapses >= lf && (card.lapses - lf) % Math.max(1, Math.ceil(lf / 2)) === 0) leech = true;
      if (conf.lapse.delays.length) {
        card.type = 3;
        card.left = conf.lapse.delays.length;
        card.due = learnDue(now, today, conf.lapse.delays[0], rollover);
      } else {
        card.due = today + card.ivl;
      }
    } else {
      let hard, good, easy;
      if (ctx.useFsrs) {
        const m2 = memoryAfter(card0, 2, today, w, rollover);
        const m3 = memoryAfter(card0, 3, today, w, rollover);
        const m4 = memoryAfter(card0, 4, today, w, rollover);
        hard = fuzz(fsrsIvl(m2), card, maxIvl);
        good = Math.max(fuzz(fsrsIvl(m3), card, maxIvl), hard + 1);
        easy = Math.max(fuzz(fsrsIvl(m4), card, maxIvl), good + 1);
      } else {
        const hf = conf.rev.hardFactor || 1.2;
        hard = Math.round(card.ivl * hf * fct);
        hard = hf > 1 ? Math.max(hard, card.ivl + 1) : Math.max(hard, 1);
        hard = fuzz(hard, card, maxIvl);
        good = Math.round((card.ivl + delay / 2) * fac * fct);
        good = Math.max(fuzz(Math.max(good, hard + 1), card, maxIvl), hard + 1);
        easy = Math.round((card.ivl + delay) * fac * (conf.rev.ease4 || 1.3) * fct);
        easy = Math.max(fuzz(Math.max(easy, good + 1), card, maxIvl), good + 1);
      }
      const ivl = Math.min(maxIvl, ease === 2 ? hard : ease === 3 ? good : easy);
      if (ease === 2) card.factor = Math.max(1300, card.factor - 150);
      if (ease === 4) card.factor += 150;
      card.ivl = ivl;
      card.due = today + ivl;
    }
  }

  card.reps += 1;
  card.lastReview = now;
  card.mod = now;
  if (mem) card.fsrs = mem;
  const ivlForLog = card.type === 2 ? card.ivl : -Math.round((card.due - now) / 1000);
  const log = {
    id: now, cid: card.id, ease, ivl: ivlForLog, lastIvl, factor: card.factor,
    time: 0, type: logType,
  };
  return { card, log, leech };
}

// Text for the interval shown on an answer button.
export function nextIntervalLabel(card, ease, ctx) {
  const { card: c } = answerCard(card, ease, ctx);
  let secs;
  if (c.type === 2) secs = (c.due - ctx.today) * 86400;
  else secs = Math.max(0, (c.due - ctx.now) / 1000);
  return formatSpan(secs);
}

export function formatSpan(secs, short = true) {
  const fmt = (n) => (Math.round(n * 10) / 10).toString().replace('.', ',');
  if (secs < 60) return short ? '<1 min' : 'méně než minuta';
  if (secs < 3600) return Math.round(secs / 60) + ' min';
  if (secs < 86400) return fmt(secs / 3600) + ' h';
  const days = secs / 86400;
  if (days < 30) return Math.round(days) + ' d';
  if (days < 365) return fmt(days / 30) + ' měs';
  return fmt(days / 365) + ' r';
}
