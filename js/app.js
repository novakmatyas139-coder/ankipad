// App shell: navigation, deck list, overview, settings, import.
import * as C from './col.js';
import { col } from './col.js';
import * as db from './db.js';
import { parsePackage } from './importer.js';
import { loadMediaNames } from './cardview.js';
import { Reviewer } from './study.js';
import { browseView, addView } from './browse.js';
import { statsView } from './stats.js';
import { deckOptionsView, customStudy, notetypesView } from './manage.js';
import { h, clear, toast, confirmDialog, promptDialog, actionSheet, progressDialog, plural } from './ui.js';

const view = () => document.getElementById('view');
const stack = [];
let current = null;
let reviewer = null;

const VIEWS = {
  decks: decksView,
  overview: overviewView,
  study: (root, p) => { reviewer = new Reviewer(root, col.decks.get(p.deckId)); },
  browse: browseView,
  add: addView,
  stats: statsView,
  settings: settingsView,
  options: deckOptionsView,
  notetypes: notetypesView,
};
const TABS = ['decks', 'add', 'browse', 'stats', 'settings'];

export function go(name, params = {}, { replace = false, tab = false } = {}) {
  if (reviewer) { reviewer.destroy(); reviewer = null; }
  if (tab) stack.length = 0;
  else if (current && !replace) stack.push(current);
  current = { name, params };
  document.body.dataset.view = name;
  document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === (TABS.includes(name) ? name : stack[0]?.name || 'decks')));
  const root = clear(view());
  root.scrollTop = 0;
  VIEWS[name](root, params);
}

export function back() {
  const prev = stack.pop();
  if (!prev) return go('decks', {}, { tab: true });
  if (reviewer) { reviewer.destroy(); reviewer = null; }
  current = prev;
  document.body.dataset.view = prev.name;
  VIEWS[prev.name](clear(view()), prev.params);
}

export function setTop({ title = 'AnkiPad', back: showBack = false, actions = [] }) {
  document.getElementById('title').textContent = title;
  document.getElementById('back').hidden = !showBack;
  clear(document.getElementById('actions')).append(...actions);
}

export function isNight() {
  const t = col.settings.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}
function applyTheme() {
  document.documentElement.dataset.theme = isNight() ? 'dark' : 'light';
}

// ---------- deck list ----------
function decksView(root) {
  setTop({
    title: 'Balíčky',
    actions: [
      h('button', { class: 'btn', onclick: () => pickFiles() }, '⬇︎ Importovat'),
      h('button', { class: 'btn', onclick: createDeck }, '+ Balíček'),
    ],
  });
  const counts = C.deckTreeCounts();
  const totals = new Map();
  for (const c of col.cards.values()) totals.set(c.did, (totals.get(c.did) || 0) + 1);
  const hasCards = (d) => [...C.deckSubtreeIds(d)].some((id) => totals.get(id));
  const list = h('div', { class: 'deck-list' });
  const row = (d, depth) => {
    const kids = C.deckChildren(d);
    const cnt = counts.get(d.id) || { new: 0, learn: 0, rev: 0 };
    const n = (v, cls) => h('span', { class: 'cnt ' + cls + (v ? '' : ' zero') }, v);
    list.append(h('div', { class: 'deck-row', style: { paddingLeft: 12 + depth * 22 + 'px' } },
      kids.length
        ? h('button', { class: 'collapse', onclick: async () => { d.collapsed = !d.collapsed; await db.put('decks', d); go('decks', {}, { replace: true }); } }, d.collapsed ? '▸' : '▾')
        : h('span', { class: 'collapse' }),
      h('button', { class: 'deck-name', onclick: () => go('overview', { deckId: d.id }) }, d.name.split('::').pop()),
      h('div', { class: 'deck-counts' }, n(cnt.new, 'c-new'), n(cnt.learn, 'c-learn'), n(cnt.rev, 'c-rev')),
      h('button', { class: 'icon-btn gear', title: 'Možnosti', onclick: () => deckMenu(d) }, '⚙︎')));
    if (!d.collapsed) for (const k of kids) row(k, depth + 1);
  };
  const tops = C.deckChildren(null).filter((d) => hasCards(d) || C.deckChildren(d).length || col.decks.size === 1 || !(d.name === 'Výchozí' || d.name === 'Default'));
  for (const d of tops) row(d, 0);

  const empty = !col.cards.size;
  root.append(h('div', { class: 'page' },
    h('div', { class: 'deck-head' }, h('span', {}, 'Balíček'), h('div', { class: 'deck-counts' }, h('span', { class: 'cnt c-new' }, 'Nové'), h('span', { class: 'cnt c-learn' }, 'Učení'), h('span', { class: 'cnt c-rev' }, 'Opak.')), h('span', { class: 'gear-space' })),
    list,
    empty ? h('div', { class: 'empty' },
      h('h2', {}, 'Vítejte v AnkiPad'),
      h('p', {}, 'Importujte balíček .apkg z Anki (např. ze Souborů nebo iCloud Drive), nebo si vytvořte vlastní karty v sekci Přidat.'),
      h('button', { class: 'btn primary big', onclick: () => pickFiles() }, 'Importovat soubor .apkg'),
      h('p', { class: 'muted small' }, 'Vše se ukládá jen v tomto iPadu a funguje bez internetu.')) : null,
    h('div', { class: 'drop-hint muted small' }, 'Soubory .apkg / .colpkg můžete také přetáhnout sem.')));
}

async function createDeck() {
  const name = await promptDialog('Název nového balíčku (podbalíček oddělte „::“):', '');
  if (!name) return;
  await C.ensureDeck(name);
  go('decks', {}, { replace: true });
}

function deckMenu(d) {
  actionSheet(d.name, [
    { label: 'Studovat', action: () => go('study', { deckId: d.id }) },
    { label: 'Možnosti balíčku', action: () => go('options', { deckId: d.id }) },
    { label: 'Vlastní studium…', action: () => customStudy(d, () => go(current.name, current.params, { replace: true })) },
    { label: 'Procházet karty', action: () => go('browse', { query: `deck:"${d.name}"` }) },
    { label: 'Přejmenovat', action: async () => {
      const nn = await promptDialog('Nový název:', d.name);
      if (nn && nn !== d.name) {
        if (C.deckByName(nn)) return toast('Balíček s tímto názvem už existuje.');
        await C.renameDeck(d, nn); go('decks', {}, { replace: true });
      }
    } },
    { label: 'Smazat', danger: true, action: async () => {
      const t = C.deckTotals(d);
      if (await confirmDialog(`Smazat balíček „${d.name}“ včetně podbalíčků a ${plural(t.total, 'karty', 'karet', 'karet')}?`, { ok: 'Smazat', danger: true })) {
        await C.deleteDeck(d); toast('Balíček smazán.'); go('decks', {}, { tab: true });
      }
    } },
  ]);
}

// ---------- overview ----------
function overviewView(root, { deckId }) {
  const d = col.decks.get(deckId);
  if (!d) return go('decks', {}, { tab: true });
  setTop({ title: d.name.split('::').pop(), back: true, actions: [h('button', { class: 'icon-btn', title: 'Možnosti', onclick: () => deckMenu(d) }, '⚙︎')] });
  const cnt = C.deckTreeCounts().get(d.id);
  const t = C.deckTotals(d);
  const due = cnt.new + cnt.learn + cnt.rev;
  root.append(h('div', { class: 'page narrow center' },
    h('h2', {}, d.name),
    h('div', { class: 'overview-counts' },
      h('div', {}, h('div', { class: 'big c-new' }, cnt.new), 'Nové'),
      h('div', {}, h('div', { class: 'big c-learn' }, cnt.learn), 'Učení'),
      h('div', {}, h('div', { class: 'big c-rev' }, cnt.rev), 'Opakování')),
    due
      ? h('button', { class: 'btn primary big', onclick: () => go('study', { deckId }) }, 'Studovat')
      : h('div', {},
        h('p', {}, '🎉 Pro dnešek máte v tomto balíčku hotovo.'),
        h('button', { class: 'btn', onclick: () => customStudy(d, () => go('overview', { deckId }, { replace: true })) }, 'Vlastní studium…')),
    h('p', { class: 'muted small' }, `Celkem ${plural(t.total, 'karta', 'karty', 'karet')}, z toho ${t.new} nových${t.susp ? `, ${t.susp} pozastavených` : ''}.`),
    h('p', { class: 'muted small' }, 'Klávesy: mezerník = ukázat odpověď, 1–4 = hodnocení, Z = zpět, E = upravit, R = přehrát zvuk.')));
}

// ---------- import ----------
function pickFiles() {
  const inp = document.getElementById('file-input');
  inp.value = '';
  inp.click();
}

async function importFiles(files) {
  for (const f of files) {
    const p = progressDialog(`Importuji ${f.name}…`);
    try {
      const pkg = await parsePackage(await f.arrayBuffer(), (s) => p.set(`${f.name}: ${s}`));
      const stats = await C.importPackage(pkg, (s) => p.set(`${f.name}: ${s}`));
      await loadMediaNames();
      p.close();
      toast(`Importováno: ${stats.notes} poznámek, ${stats.cards} karet, ${stats.media} médií${stats.updated ? `, aktualizováno ${stats.updated}` : ''}.`, 4500);
    } catch (e) {
      console.error(e);
      p.close();
      toast(`Import se nezdařil: ${e.message}`, 6000);
    }
  }
  go('decks', {}, { tab: true });
}

// ---------- settings ----------
function settingsView(root) {
  setTop({ title: 'Nastavení' });
  const s = col.settings;
  const save = () => { C.saveSettings(); applyTheme(); };
  const toggle = (label, key, help) => h('label', { class: 'opt' },
    h('div', {}, h('div', { class: 'opt-label' }, label), help ? h('div', { class: 'muted small' }, help) : null),
    h('input', { type: 'checkbox', class: 'switch', checked: s[key], onchange: (e) => { s[key] = e.target.checked; save(); } }));
  const select = (label, key, options, conv = (x) => x) => {
    const el = h('select', { class: 'input', onchange: (e) => { s[key] = conv(e.target.value); save(); } }, options.map(([v, l]) => h('option', { value: v }, l)));
    el.value = String(s[key]);
    return h('label', { class: 'opt' }, h('div', { class: 'opt-label' }, label), el);
  };
  const storage = h('span', { class: 'muted' }, '…');
  if (navigator.storage?.estimate) {
    navigator.storage.estimate().then((e) => { storage.textContent = `${(e.usage / 1048576).toFixed(1)} MB z ${(e.quota / 1048576 / 1024).toFixed(1)} GB`; });
  }
  const persisted = h('span', { class: 'muted' }, '');
  navigator.storage?.persisted?.().then((p) => { persisted.textContent = p ? 'Ano' : 'Ne'; });

  const fsrsW = h('textarea', { class: 'code', rows: 3, placeholder: 'Výchozí parametry FSRS-5 (lze vložit 19 čísel z Anki)', value: s.fsrsW, onchange: (e) => { s.fsrsW = e.target.value; save(); } });

  root.append(h('div', { class: 'page narrow' },
    h('h3', {}, 'Vzhled'),
    select('Motiv', 'theme', [['auto', 'Podle systému'], ['light', 'Světlý'], ['dark', 'Tmavý']]),
    toggle('Tmavé karty v tmavém motivu', 'cardNight', 'Přidá kartám třídu nightMode jako v Anki.'),
    h('h3', {}, 'Studium'),
    select('Nový den začíná v', 'rollover', [...Array(24).keys()].map((i) => [i, `${i}:00`]), Number),
    select('Pořadí nových karet', 'newOrder', [['mix', 'Promíchat s opakováním'], ['after', 'Po opakování'], ['before', 'Před opakováním']]),
    select('Učit se napřed (fronta učení)', 'learnAhead', [[0, 'Ne'], [5, '5 min'], [10, '10 min'], [20, '20 min'], [60, '60 min']], Number),
    toggle('Automaticky přehrávat zvuk', 'autoplay'),
    toggle('Zobrazit intervaly na tlačítkách', 'showIntervals'),
    toggle('Zobrazit počty zbývajících karet', 'showCounts'),
    toggle('Automaticky aktivovat pole pro psaní odpovědi', 'typeFocus'),
    h('h3', {}, 'Plánovač'),
    toggle('Použít FSRS', 'fsrs', 'Moderní algoritmus místo SM-2. Požadovanou retenci nastavíte v možnostech balíčku.'),
    h('label', { class: 'opt col' }, h('div', { class: 'opt-label' }, 'Parametry FSRS'), fsrsW),
    h('h3', {}, 'Typy poznámek'),
    h('button', { class: 'btn', onclick: () => go('notetypes') }, 'Spravovat typy poznámek a šablony…'),
    h('h3', {}, 'Data'),
    h('div', { class: 'opt' }, h('div', { class: 'opt-label' }, 'Využité místo'), storage),
    h('div', { class: 'opt' }, h('div', { class: 'opt-label' }, 'Trvalé úložiště'), h('div', { class: 'row gap' }, persisted,
      h('button', { class: 'btn small', onclick: async () => { const ok = await navigator.storage?.persist?.(); persisted.textContent = ok ? 'Ano' : 'Ne'; toast(ok ? 'Úložiště je trvalé.' : 'Prohlížeč trvalé úložiště nepovolil. Přidejte aplikaci na plochu.'); } }, 'Požádat'))),
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn', onclick: doBackup }, 'Exportovat zálohu'),
      h('button', { class: 'btn', onclick: () => document.getElementById('backup-input').click() }, 'Obnovit ze zálohy'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (await confirmDialog('Opravdu smazat VŠECHNY balíčky, karty, média a průběh? Tuto akci nelze vrátit.', { ok: 'Smazat vše', danger: true })) {
          await C.wipeAll(); await loadMediaNames(); toast('Vše smazáno.'); go('decks', {}, { tab: true });
        }
      } }, 'Smazat všechna data')),
    h('p', { class: 'muted small' }, 'Data jsou uložena jen v tomto zařízení (v úložišti prohlížeče). Pravidelně si exportujte zálohu do Souborů.'),
    h('h3', {}, 'O aplikaci'),
    h('div', { class: 'opt' }, h('div', { class: 'opt-label' }, 'Verze'), h('div', { class: 'row gap' }, versionEl(),
      h('button', { class: 'btn small', onclick: checkUpdate }, 'Zkontrolovat aktualizaci'))),
    h('p', { class: 'muted small' }, 'AnkiPad – offline opakovač kartiček kompatibilní s balíčky Anki (.apkg, .colpkg). Není oficiální aplikací Anki.')));
}

function versionEl() {
  const el = h('span', { class: 'muted' }, '…');
  (window.caches ? caches.keys() : Promise.resolve([])).then((keys) => {
    const k = keys.find((x) => x.startsWith('ankipad-'));
    el.textContent = k ? k.slice(8) : 'bez offline režimu';
  });
  return el;
}

async function checkUpdate() {
  const reg = await navigator.serviceWorker?.getRegistration();
  if (!reg) return toast('Offline režim není aktivní (otevřete aplikaci přes https).');
  try { await reg.update(); } catch { return toast('Nelze se připojit – zkuste to s internetem.'); }
  if (reg.installing || reg.waiting) toast('Stahuji novou verzi, aplikace se za chvíli sama obnoví…', 5000);
  else toast('Máte nejnovější verzi.');
}

async function doBackup() {
  const p = progressDialog('Připravuji zálohu…');
  try {
    const blob = await C.exportBackup((s) => p.set(s));
    p.close();
    const name = `AnkiPad-zaloha-${new Date().toISOString().slice(0, 10)}.zip`;
    const file = new File([blob], name, { type: 'application/zip' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
  } catch (e) {
    p.close();
    toast('Záloha se nezdařila: ' + e.message, 5000);
  }
}

async function doRestore(file) {
  if (!(await confirmDialog('Obnovení ze zálohy nahradí všechna současná data. Pokračovat?', { ok: 'Obnovit', danger: true }))) return;
  const p = progressDialog('Obnovuji…');
  try {
    await C.restoreBackup(await file.arrayBuffer(), (s) => p.set(s));
    await loadMediaNames();
    p.close();
    toast('Záloha obnovena.');
    applyTheme();
    go('decks', {}, { tab: true });
  } catch (e) {
    p.close();
    toast('Obnovení se nezdařilo: ' + e.message, 5000);
  }
}

// ---------- boot ----------
async function boot() {
  try {
    await C.load();
    await loadMediaNames();
  } catch (e) {
    document.getElementById('view').innerHTML = `<div class="page"><h2>Nelze otevřít úložiště</h2><p>${e.message}</p><p>V soukromém režimu Safari aplikace nefunguje.</p></div>`;
    return;
  }
  applyTheme();
  window.addEventListener('ankipad-error', (e) => toast('Chyba ukládání: ' + (e.detail?.message || e.detail), 5000));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  document.getElementById('back').addEventListener('click', () => back());
  document.querySelectorAll('#tabbar button').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab, {}, { tab: true })));
  const fi = document.getElementById('file-input');
  fi.addEventListener('change', () => fi.files.length && importFiles([...fi.files]));
  const bi = document.getElementById('backup-input');
  bi.addEventListener('change', () => bi.files[0] && doRestore(bi.files[0]));
  // drag & drop
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])].filter((f) => /\.(apkg|colpkg|zip)$/i.test(f.name));
    if (files.length) importFiles(files);
  });
  // keyboard shortcuts for tabs (when not studying)
  document.addEventListener('keydown', (e) => {
    if (document.body.dataset.view === 'study' || document.querySelector('.modal-back')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key === 'a' || e.key === 'A') { e.preventDefault(); go('add', {}, { tab: true }); }
    else if (e.key === 'b' || e.key === 'B') { e.preventDefault(); go('browse', {}, { tab: true }); }
    else if (e.key === 'd' || e.key === 'D') go('decks', {}, { tab: true });
    else if (e.key === 's' && current?.name === 'overview') go('study', current.params);
  });
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  go('decks', {}, { tab: true });
  const dev = /^(localhost|127\.)/.test(location.hostname) && !location.search.includes('sw');
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !dev) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) location.reload(); });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {}))
      .catch((e) => console.warn('SW', e));
  }
}

boot();
