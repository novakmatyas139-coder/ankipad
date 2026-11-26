// Statistics screen.
import * as C from './col.js';
import { col } from './col.js';
import * as db from './db.js';
import { dayNum } from './scheduler.js';
import { h, clear } from './ui.js';
import { setTop } from './app.js';

function bars(values, { labels, color = 'var(--accent)', height = 140, fmt = (v) => v } = {}) {
  const max = Math.max(1, ...values);
  return h('div', { class: 'chart' },
    h('div', { class: 'bars', style: { height: height + 'px' } },
      values.map((v, i) => h('div', { class: 'bar-col', title: `${labels ? labels[i] : i}: ${fmt(v)}` },
        h('div', { class: 'bar', style: { height: (v / max) * 100 + '%', background: color } })))),
    h('div', { class: 'bar-axis' },
      h('span', {}, labels ? labels[0] : ''), h('span', {}, labels ? labels[Math.floor(labels.length / 2)] : ''), h('span', {}, labels ? labels[labels.length - 1] : '')),
    h('div', { class: 'muted small' }, `max ${fmt(max)}`));
}

export async function statsView(root) {
  setTop({ title: 'Statistiky' });
  clear(root);
  const sel = h('select', { class: 'input' }, h('option', { value: '' }, 'Celá kolekce'),
    [...col.decks.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs')).map((d) => h('option', { value: d.id }, d.name)));
  sel.value = col.settings.statsDeck && col.decks.has(col.settings.statsDeck) ? String(col.settings.statsDeck) : '';
  const body = h('div');
  root.append(h('div', { class: 'page' }, h('div', { class: 'row gap' }, h('span', {}, 'Balíček:'), sel), body));
  sel.addEventListener('change', () => { col.settings.statsDeck = Number(sel.value) || null; C.saveSettings(); draw(); });
  const allLogs = await db.getAll('revlog');

  function draw() {
    clear(body);
    const deck = col.decks.get(Number(sel.value));
    const ids = deck ? C.deckSubtreeIds(deck) : null;
    const cards = [...col.cards.values()].filter((c) => !ids || ids.has(c.did));
    const cardIds = new Set(cards.map((c) => c.id));
    const logs = allLogs.filter((l) => cardIds.has(l.cid));
    const roll = col.settings.rollover;
    const t = C.today();

    // today
    const todays = logs.filter((l) => dayNum(l.id, roll) === t);
    const time = todays.reduce((s, l) => s + l.time, 0);
    const again = todays.filter((l) => l.ease === 1).length;
    const correctMature = todays.filter((l) => l.type === 1 && l.lastIvl >= 21);
    body.append(h('section', { class: 'card-box' },
      h('h3', {}, 'Dnes'),
      todays.length
        ? h('p', {}, `Prostudováno ${todays.length} karet za ${Math.round(time / 60000)} min (${(time / 1000 / Math.max(1, todays.length)).toFixed(1)} s/kartu).`,
          h('br'), `Znovu: ${again} (${Math.round((again / todays.length) * 100)} %).`,
          correctMature.length ? ` Úspěšnost u zralých karet: ${Math.round((correctMature.filter((l) => l.ease > 1).length / correctMature.length) * 100)} %.` : '')
        : h('p', { class: 'muted' }, 'Dnes jste ještě nestudovali.')));

    // card counts
    const counts = { new: 0, learn: 0, young: 0, mature: 0, susp: 0 };
    for (const c of cards) {
      if (c.susp) counts.susp++;
      else if (c.type === 0) counts.new++;
      else if (c.type === 1 || c.type === 3) counts.learn++;
      else if (c.ivl >= 21) counts.mature++;
      else counts.young++;
    }
    const total = cards.length || 1;
    const seg = (n, cls, label) => (n ? h('div', { class: 'seg ' + cls, style: { flex: n }, title: `${label}: ${n}` }) : null);
    body.append(h('section', { class: 'card-box' },
      h('h3', {}, `Počty karet (${cards.length})`),
      h('div', { class: 'stack-bar' }, seg(counts.new, 's-new', 'Nové'), seg(counts.learn, 's-learn', 'Učení'), seg(counts.young, 's-young', 'Mladé'), seg(counts.mature, 's-mature', 'Zralé'), seg(counts.susp, 's-susp', 'Pozastavené')),
      h('div', { class: 'legend' },
        [['s-new', 'Nové', counts.new], ['s-learn', 'Učení', counts.learn], ['s-young', 'Mladé', counts.young], ['s-mature', 'Zralé', counts.mature], ['s-susp', 'Pozastavené', counts.susp]]
          .map(([cls, l, n]) => h('span', {}, h('i', { class: 'dot ' + cls }), `${l}: ${n} (${Math.round((n / total) * 100)} %)`)))));

    // forecast
    const days = 31;
    const fc = new Array(days).fill(0);
    for (const c of cards) {
      if (c.susp) continue;
      if (c.type === 2) { const d = Math.max(0, c.due - t); if (d < days) fc[d]++; }
      else if (c.type === 1 || c.type === 3) { const d = Math.max(0, dayNum(c.due, roll) - t); if (d < days) fc[d]++; }
    }
    body.append(h('section', { class: 'card-box' },
      h('h3', {}, 'Předpověď na 30 dní'),
      h('p', { class: 'muted small' }, `Celkem ${fc.reduce((a, b) => a + b, 0)} opakování, průměrně ${(fc.reduce((a, b) => a + b, 0) / days).toFixed(1)} denně.`),
      bars(fc, { labels: fc.map((_, i) => (i === 0 ? 'dnes' : '+' + i)), color: 'var(--green)' })));

    // history
    const hist = new Array(30).fill(0);
    const histTime = new Array(30).fill(0);
    for (const l of logs) {
      const d = t - dayNum(l.id, roll);
      if (d >= 0 && d < 30) { hist[29 - d]++; histTime[29 - d] += l.time; }
    }
    const studied = hist.filter((x) => x > 0).length;
    body.append(h('section', { class: 'card-box' },
      h('h3', {}, 'Opakování za posledních 30 dní'),
      h('p', { class: 'muted small' }, `Studováno ${studied} z 30 dní, celkem ${hist.reduce((a, b) => a + b, 0)} opakování, ${Math.round(histTime.reduce((a, b) => a + b, 0) / 60000)} min.`),
      bars(hist, { labels: hist.map((_, i) => (i === 29 ? 'dnes' : '−' + (29 - i))) })));

    // retention
    const month = logs.filter((l) => t - dayNum(l.id, roll) < 30 && l.type === 1);
    const young = month.filter((l) => l.lastIvl < 21), mature = month.filter((l) => l.lastIvl >= 21);
    const pct = (arr) => (arr.length ? Math.round((arr.filter((l) => l.ease > 1).length / arr.length) * 1000) / 10 + ' %' : '—');
    body.append(h('section', { class: 'card-box' },
      h('h3', {}, 'Skutečná úspěšnost (30 dní)'),
      h('table', { class: 'info-table' },
        h('tr', {}, h('th', {}, 'Mladé karty'), h('td', {}, `${pct(young)} (${young.length} opakování)`)),
        h('tr', {}, h('th', {}, 'Zralé karty'), h('td', {}, `${pct(mature)} (${mature.length} opakování)`)),
        h('tr', {}, h('th', {}, 'Celkem'), h('td', {}, `${pct(month)} (${month.length} opakování)`)))));

    // intervals
    const ivls = cards.filter((c) => c.type === 2 && !c.susp).map((c) => c.ivl);
    if (ivls.length) {
      const buckets = [1, 2, 3, 5, 7, 14, 21, 30, 60, 90, 180, 365, Infinity];
      const names = ['1', '2', '3', '4–5', '6–7', '8–14', '15–21', '22–30', '1–2 m', '2–3 m', '3–6 m', '6–12 m', '1 r+'];
      const cnt = new Array(buckets.length).fill(0);
      for (const v of ivls) cnt[buckets.findIndex((b) => v <= b)]++;
      body.append(h('section', { class: 'card-box' },
        h('h3', {}, 'Intervaly'),
        h('p', { class: 'muted small' }, `Průměrný interval ${(ivls.reduce((a, b) => a + b, 0) / ivls.length).toFixed(1)} d, nejdelší ${Math.max(...ivls)} d.`),
        bars(cnt, { labels: names, color: 'var(--accent2)' })));
    }
  }
  draw();
}
