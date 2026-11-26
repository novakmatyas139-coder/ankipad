// Deck options, custom study and note type management.
import * as C from './col.js';
import { col } from './col.js';
import * as db from './db.js';
import { normalizeConf } from './scheduler.js';
import { h, clear, toast, modal, confirmDialog, promptDialog } from './ui.js';
import { setTop, back } from './app.js';

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);
const steps = (s) => String(s).split(/[\s,]+/).filter(Boolean).map((x) => {
  const m = /^([\d.]+)\s*([smhd]?)$/.exec(x);
  if (!m) return NaN;
  const v = Number(m[1]);
  return { s: v / 60, m: v, h: v * 60, d: v * 1440, '': v }[m[2]];
}).filter((x) => x > 0);
const fmtSteps = (arr) => arr.map((m) => (m >= 1440 && m % 1440 === 0 ? m / 1440 + 'd' : m >= 60 && m % 60 === 0 ? m / 60 + 'h' : m < 1 ? Math.round(m * 60) + 's' : m + 'm')).join(' ');

export function deckOptionsView(root, { deckId }) {
  const deck = col.decks.get(deckId);
  setTop({ title: 'Možnosti: ' + deck.name.split('::').pop(), back: true });
  clear(root);
  let conf = { ...C.deckConf(deck) };
  const presetSel = h('select', { class: 'input' });
  const fillPresets = () => {
    clear(presetSel).append(...[...col.dconf.values()].map((c) => {
      const used = [...col.decks.values()].filter((d) => d.confId === c.id).length;
      return h('option', { value: c.id }, `${c.name} (${used} ${used === 1 ? 'balíček' : 'balíčků'})`);
    }));
    presetSel.value = String(conf.id);
  };
  fillPresets();
  const form = h('div');
  const f = {};
  const field = (label, key, value, help, type = 'number') => {
    f[key] = h('input', { class: 'input', type, value, inputmode: type === 'number' ? 'decimal' : undefined, step: 'any' });
    return h('label', { class: 'opt' }, h('div', {}, h('div', { class: 'opt-label' }, label), help ? h('div', { class: 'muted small' }, help) : null), f[key]);
  };
  const draw = () => {
    clear(form).append(
      h('h3', {}, 'Denní limity'),
      field('Nové karty za den', 'newPerDay', conf.new.perDay),
      field('Maximum opakování za den', 'revPerDay', conf.rev.perDay),
      h('h3', {}, 'Nové karty'),
      field('Kroky učení', 'delays', fmtSteps(conf.new.delays), 'Např. „1m 10m“ nebo „10m 1d“', 'text'),
      field('Interval po absolvování (dny)', 'grad', conf.new.ints[0]),
      field('Interval při „Snadné“ (dny)', 'easy', conf.new.ints[1]),
      field('Počáteční snadnost (%)', 'initFactor', conf.new.initialFactor / 10),
      h('h3', {}, 'Zapomenuté karty'),
      field('Kroky znovu učení', 'lapseDelays', fmtSteps(conf.lapse.delays), 'Prázdné = bez kroků', 'text'),
      field('Nový interval (násobek)', 'lapseMult', conf.lapse.mult, '0 = začít od minimálního intervalu'),
      field('Minimální interval (dny)', 'minInt', conf.lapse.minInt),
      field('Práh pijavice (počet chyb)', 'leech', conf.lapse.leechFails),
      h('label', { class: 'opt' }, h('div', { class: 'opt-label' }, 'Akce pro pijavici'),
        f.leechAction = h('select', { class: 'input' }, h('option', { value: 1 }, 'Jen štítek'), h('option', { value: 0 }, 'Pozastavit kartu'))),
      h('h3', {}, 'Pokročilé'),
      field('Maximální interval (dny)', 'maxIvl', conf.rev.maxIvl),
      field('Bonus za „Snadné“', 'ease4', conf.rev.ease4),
      field('Násobek intervalu', 'ivlFct', conf.rev.ivlFct),
      field('Interval „Těžké“ (násobek)', 'hard', conf.rev.hardFactor),
      field('Požadovaná retence (FSRS)', 'retention', conf.desiredRetention, col.settings.fsrs ? 'FSRS je zapnuté v Nastavení.' : 'Použije se jen se zapnutým FSRS (Nastavení).'),
    );
    f.leechAction.value = String(conf.lapse.leechAction ?? 1);
  };
  draw();
  presetSel.addEventListener('change', () => { conf = { ...col.dconf.get(Number(presetSel.value)) }; draw(); });

  const collect = () => normalizeConf({
    id: conf.id, name: conf.name,
    new: { perDay: num(f.newPerDay.value, 20), delays: steps(f.delays.value), ints: [num(f.grad.value, 1), num(f.easy.value, 4)], initialFactor: Math.round(num(f.initFactor.value, 250) * 10) },
    lapse: { delays: steps(f.lapseDelays.value), mult: num(f.lapseMult.value, 0), minInt: num(f.minInt.value, 1), leechFails: num(f.leech.value, 8), leechAction: Number(f.leechAction.value) },
    rev: { perDay: num(f.revPerDay.value, 200), maxIvl: num(f.maxIvl.value, 36500), ease4: num(f.ease4.value, 1.3), ivlFct: num(f.ivlFct.value, 1), hardFactor: num(f.hard.value, 1.2) },
    desiredRetention: Math.min(0.99, Math.max(0.7, num(f.retention.value, 0.9))),
  });

  async function save() {
    const c = collect();
    col.dconf.set(c.id, c);
    deck.confId = c.id;
    await Promise.all([db.put('dconf', c), db.put('decks', deck)]);
    toast('Možnosti uloženy.');
    back();
  }
  async function clone() {
    const name = await promptDialog('Název nové předvolby:', conf.name + ' (kopie)');
    if (!name) return;
    const c = { ...collect(), id: C.newId(), name };
    col.dconf.set(c.id, c);
    await db.put('dconf', c);
    conf = c;
    fillPresets();
    draw();
  }
  async function rename() {
    const name = await promptDialog('Přejmenovat předvolbu:', conf.name);
    if (!name) return;
    conf.name = name;
    const c = { ...collect(), name };
    col.dconf.set(c.id, c);
    await db.put('dconf', c);
    fillPresets();
  }
  async function applyToChildren() {
    const c = collect();
    col.dconf.set(c.id, c);
    const ds = [...col.decks.values()].filter((d) => d.id === deck.id || d.name.startsWith(deck.name + '::'));
    for (const d of ds) d.confId = c.id;
    await Promise.all([db.put('dconf', c), db.put('decks', ds)]);
    toast(`Předvolba použita pro ${ds.length} balíčků.`);
  }

  root.append(h('div', { class: 'page narrow' },
    h('label', { class: 'opt' }, h('div', { class: 'opt-label' }, 'Předvolba'), presetSel),
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn', onclick: clone }, 'Klonovat'),
      h('button', { class: 'btn', onclick: rename }, 'Přejmenovat'),
      h('button', { class: 'btn', onclick: applyToChildren }, 'Použít i pro podbalíčky')),
    form,
    h('div', { class: 'row end sticky-bottom' }, h('button', { class: 'btn', onclick: () => back() }, 'Zrušit'), h('button', { class: 'btn primary', onclick: save }, 'Uložit'))));
}

export function customStudy(deck, onDone) {
  const n = h('input', { class: 'input', type: 'number', value: 10, inputmode: 'numeric' });
  const sel = h('select', { class: 'input' },
    h('option', { value: 'new' }, 'Zvýšit dnešní limit nových karet o'),
    h('option', { value: 'rev' }, 'Zvýšit dnešní limit opakování o'),
    h('option', { value: 'ahead' }, 'Opakovat napřed – karty splatné během (dní)'),
    h('option', { value: 'forgot' }, 'Znovu projít karty hodnocené „Znovu“ za posledních (dní)'));
  const m = modal([
    h('h3', {}, 'Vlastní studium'),
    sel, n,
    h('div', { class: 'modal-buttons' },
      h('button', { class: 'btn', onclick: () => m.close() }, 'Zrušit'),
      h('button', { class: 'btn primary', onclick: go }, 'OK')),
  ]);
  async function go() {
    const v = Math.max(1, Number(n.value) || 1);
    const t = C.todayDone(deck);
    if (sel.value === 'new') t.extraNew = (t.extraNew || 0) + v;
    else if (sel.value === 'rev') t.extraRev = (t.extraRev || 0) + v;
    else {
      const ids = C.deckSubtreeIds(deck);
      const today = C.today();
      let cards;
      if (sel.value === 'ahead') {
        cards = [...col.cards.values()].filter((c) => ids.has(c.did) && c.type === 2 && !c.susp && c.due > today && c.due <= today + v);
        for (const c of cards) c.due = today;
      } else {
        const since = C.dayStartMsFor(today - v + 1);
        const logs = (await db.getAll('revlog')).filter((l) => l.id >= since && l.ease === 1);
        const cids = new Set(logs.map((l) => l.cid));
        cards = [...col.cards.values()].filter((c) => cids.has(c.id) && ids.has(c.did) && c.type === 2 && !c.susp);
        for (const c of cards) c.due = today;
      }
      await C.saveCards(cards);
      t.extraRev = (t.extraRev || 0) + cards.length;
      toast(`Přidáno ${cards.length} karet k dnešnímu opakování.`);
    }
    await db.put('decks', deck);
    m.close();
    onDone && onDone();
  }
}

// ---------- note types ----------
export function notetypesView(root) {
  setTop({ title: 'Typy poznámek', back: true });
  clear(root);
  const list = h('div', { class: 'list' });
  const draw = () => {
    clear(list);
    for (const nt of [...col.notetypes.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs'))) {
      const count = [...col.notes.values()].filter((n) => n.mid === nt.id).length;
      list.append(h('button', { class: 'list-item', onclick: () => editNotetype(nt, draw) },
        h('span', {}, nt.name), h('span', { class: 'muted' }, `${count} poznámek`)));
    }
  };
  draw();
  root.append(h('div', { class: 'page narrow' },
    list,
    h('div', { class: 'row gap' },
      h('button', { class: 'btn', onclick: async () => {
        const src = [...col.notetypes.values()][0];
        const name = await promptDialog('Název nového typu (vznikne kopií „' + src.name + '“):', src.name + ' – kopie');
        if (!name) return;
        const nt = JSON.parse(JSON.stringify(src));
        nt.id = C.newId(); nt.name = name;
        col.notetypes.set(nt.id, nt);
        await db.put('notetypes', nt);
        draw();
      } }, 'Přidat typ (kopie)'))));
}

function editNotetype(nt, onChange) {
  let tIdx = 0;
  const body = h('div');
  const notesOf = () => [...col.notes.values()].filter((n) => n.mid === nt.id);
  const save = async () => { col.notetypes.set(nt.id, nt); await db.put('notetypes', nt); onChange(); };

  const fieldsPane = () => h('div', {},
    h('h4', {}, 'Pole'),
    nt.fields.map((name, i) => h('div', { class: 'row gap' },
      h('span', { class: 'grow' }, `${i + 1}. ${name}`),
      h('button', { class: 'btn small', onclick: async () => {
        const nn = await promptDialog('Nový název pole:', name);
        if (!nn || nn === name || nt.fields.includes(nn)) return;
        nt.fields[i] = nn;
        const re = new RegExp(`(\\{\\{[#^/]?(?:[^}:]*:)*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}\\}`, 'g');
        for (const t of nt.templates) { t.qfmt = t.qfmt.replace(re, `$1${nn}}}`); t.afmt = t.afmt.replace(re, `$1${nn}}}`); }
        await save(); draw();
      } }, 'Přejmenovat'),
      h('button', { class: 'btn small', disabled: i === 0, onclick: async () => {
        if (i === 0) return;
        [nt.fields[i - 1], nt.fields[i]] = [nt.fields[i], nt.fields[i - 1]];
        const ns = notesOf();
        for (const n of ns) [n.flds[i - 1], n.flds[i]] = [n.flds[i], n.flds[i - 1]];
        await db.put('notes', ns); await save(); draw();
      } }, '↑'),
      h('button', { class: 'btn small danger', disabled: nt.fields.length < 2, onclick: async () => {
        if (nt.fields.length < 2) return;
        if (!(await confirmDialog(`Smazat pole „${name}“ ze všech poznámek tohoto typu?`, { ok: 'Smazat', danger: true }))) return;
        nt.fields.splice(i, 1);
        const ns = notesOf();
        for (const n of ns) n.flds.splice(i, 1);
        await db.put('notes', ns); await save(); draw();
      } }, 'Smazat'))),
    h('button', { class: 'btn', onclick: async () => {
      const nn = await promptDialog('Název nového pole:', '');
      if (!nn || nt.fields.includes(nn)) return;
      nt.fields.push(nn);
      const ns = notesOf();
      for (const n of ns) n.flds.push('');
      await db.put('notes', ns); await save(); draw();
    } }, '+ Přidat pole'));

  const templatesPane = () => {
    const t = nt.templates[tIdx];
    const tabs = h('div', { class: 'row gap wrap' }, nt.templates.map((tt, i) => h('button', { class: 'btn small' + (i === tIdx ? ' primary' : ''), onclick: () => { tIdx = i; draw(); } }, tt.name)));
    const q = h('textarea', { class: 'code', rows: 6, spellcheck: 'false', value: t.qfmt });
    const a = h('textarea', { class: 'code', rows: 6, spellcheck: 'false', value: t.afmt });
    const css = h('textarea', { class: 'code', rows: 8, spellcheck: 'false', value: nt.css });
    return h('div', {},
      h('h4', {}, nt.kind === 1 ? 'Šablona (cloze)' : 'Šablony karet'), tabs,
      h('div', { class: 'field-label' }, 'Přední šablona'), q,
      h('div', { class: 'field-label' }, 'Zadní šablona'), a,
      h('div', { class: 'field-label' }, 'Styl (CSS, společný)'), css,
      h('div', { class: 'row gap wrap' },
        h('button', { class: 'btn primary', onclick: async () => {
          t.qfmt = q.value; t.afmt = a.value; nt.css = css.value;
          await save(); toast('Šablona uložena.');
          await regenerate();
        } }, 'Uložit šablonu'),
        nt.kind !== 1 ? h('button', { class: 'btn', onclick: async () => {
          const name = await promptDialog('Název nové šablony karty:', 'Karta ' + (nt.templates.length + 1));
          if (!name) return;
          nt.templates.push({ name, ord: nt.templates.length, qfmt: `{{${nt.fields[1] || nt.fields[0]}}}`, afmt: `{{FrontSide}}\n\n<hr id=answer>\n\n{{${nt.fields[0]}}}` });
          tIdx = nt.templates.length - 1;
          await save(); await regenerate(); draw();
        } }, '+ Přidat šablonu') : null,
        nt.kind !== 1 && nt.templates.length > 1 ? h('button', { class: 'btn danger', onclick: async () => {
          const cards = [...col.cards.values()].filter((c) => col.notes.get(c.nid)?.mid === nt.id && c.ord === tIdx);
          if (!(await confirmDialog(`Smazat šablonu „${t.name}“ a ${cards.length} karet?`, { ok: 'Smazat', danger: true }))) return;
          await C.removeCards(cards.map((c) => c.id));
          nt.templates.splice(tIdx, 1);
          nt.templates.forEach((tt, i) => { tt.ord = i; });
          const shifted = [...col.cards.values()].filter((c) => col.notes.get(c.nid)?.mid === nt.id && c.ord > tIdx);
          for (const c of shifted) c.ord--;
          await C.saveCards(shifted);
          tIdx = 0;
          await save(); draw();
        } }, 'Smazat šablonu') : null,
        h('button', { class: 'btn', onclick: async () => {
          const nn = await promptDialog('Název šablony:', t.name);
          if (nn) { t.name = nn; await save(); draw(); }
        } }, 'Přejmenovat šablonu')));
  };

  async function regenerate() {
    let added = 0;
    for (const n of notesOf()) added += (await C.saveNote(n)).length;
    if (added) toast(`Vytvořeno nových karet: ${added}`);
  }

  const draw = () => {
    clear(body).append(
      h('div', { class: 'row gap' }, h('h3', { class: 'grow' }, nt.name),
        h('button', { class: 'btn small', onclick: async () => { const nn = await promptDialog('Nový název typu:', nt.name); if (nn) { nt.name = nn; await save(); draw(); } } }, 'Přejmenovat'),
        h('button', { class: 'btn small danger', onclick: async () => {
          const ns = notesOf();
          if (col.notetypes.size < 2) return toast('Poslední typ poznámky nelze smazat.');
          if (!(await confirmDialog(`Smazat typ „${nt.name}“ a ${ns.length} poznámek?`, { ok: 'Smazat', danger: true }))) return;
          await C.deleteNotes(ns.map((n) => n.id));
          col.notetypes.delete(nt.id);
          await db.del('notetypes', nt.id);
          m.close(); onChange();
        } }, 'Smazat typ')),
      fieldsPane(), templatesPane(),
      h('p', { class: 'muted small' }, 'Tip: {{Pole}}, {{type:Pole}} pro psaní odpovědi, {{cloze:Text}}, {{hint:Pole}}, {{#Pole}}…{{/Pole}}, {{FrontSide}}.'));
  };
  draw();
  const m = modal([body, h('div', { class: 'modal-buttons' }, h('button', { class: 'btn primary', onclick: () => m.close() }, 'Hotovo'))], { wide: true });
}
