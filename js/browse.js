// Card browser, note editor, add-note screen, card info.
import * as C from './col.js';
import { col } from './col.js';
import * as db from './db.js';
import { stripHtml, stripMedia, renderCard, TYPE_MARKER, compareAnswer, escapeHtml } from './template.js';
import { CardFrame, addMediaName, prefetch, mediaUrl, hasMedia } from './cardview.js';
import { mimeFor } from './importer.js';
import { formatSpan } from './scheduler.js';
import { h, clear, toast, modal, confirmDialog, fmtDate, actionSheet } from './ui.js';
import { setTop, isNight } from './app.js';

// ---------- search ----------
function tokenize(q) {
  const out = [];
  const re = /(-?)(?:([\wÀ-ɏ-]+):)?(?:"([^"]*)"|(\S+))/g;
  let m;
  while ((m = re.exec(q))) out.push({ neg: !!m[1], key: (m[2] || '').toLowerCase(), val: m[3] ?? m[4] ?? '' });
  return out;
}
const wild = (s) => new RegExp('^' + s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/_/g, '.') + '$', 'i');
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function search(query) {
  const toks = tokenize(query.trim());
  const t = C.today();
  const textCache = new Map();
  const noteText = (n) => {
    if (!textCache.has(n.id)) textCache.set(n.id, fold(stripHtml(stripMedia(n.flds.join(' ')))));
    return textCache.get(n.id);
  };
  const tests = toks.map((tk) => {
    const v = tk.val;
    let fn;
    switch (tk.key) {
      case 'deck': {
        const re = wild(v);
        fn = (c) => { const d = col.decks.get(c.did); return d && (re.test(d.name) || d.name.toLowerCase().startsWith(v.toLowerCase().replace(/\*$/, '') + '::')); };
        break;
      }
      case 'tag': { const re = wild(v); fn = (c, n) => n.tags.some((tg) => re.test(tg) || tg.toLowerCase().startsWith(v.toLowerCase() + '::')); break; }
      case 'is':
        fn = {
          new: (c) => c.type === 0, learn: (c) => c.type === 1 || c.type === 3, review: (c) => c.type === 2 || c.type === 3,
          due: (c) => (c.type === 2 && c.due <= t) || ((c.type === 1 || c.type === 3) && c.due < C.endOfToday()),
          suspended: (c) => c.susp, buried: (c) => c.bury && c.bury >= t,
        }[v.toLowerCase()] || (() => true);
        break;
      case 'flag': fn = (c) => c.flags === Number(v); break;
      case 'card': fn = (c, n, nt) => (/^\d+$/.test(v) ? c.ord === Number(v) - 1 : wild(v).test(nt?.templates[c.ord]?.name || '')); break;
      case 'note': { const re = wild(v); fn = (c, n, nt) => re.test(nt?.name || ''); break; }
      case 'nid': fn = (c) => String(c.nid) === v; break;
      case 'cid': fn = (c) => String(c.id) === v; break;
      case 'prop': {
        const m = /^(ivl|due|reps|lapses|ease)(<=|>=|!=|=|<|>)(-?[\d.]+)$/.exec(v);
        if (!m) { fn = () => true; break; }
        const [, p, op, num] = m;
        const val = (c) => (p === 'ivl' ? c.ivl : p === 'due' ? (c.type === 2 ? c.due - t : NaN) : p === 'ease' ? c.factor / 1000 : c[p]);
        const cmp = { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '=': (a, b) => a === b, '!=': (a, b) => a !== b }[op];
        fn = (c) => cmp(val(c), Number(num));
        break;
      }
      case 'rated': {
        const days = Math.max(1, Number(v.split(':')[0]) || 1);
        const since = C.dayStartMsFor(t - days + 1);
        fn = (c) => c.lastReview >= since;
        break;
      }
      case '': { const f = fold(v); fn = (c, n) => noteText(n).includes(f); break; }
      default: {
        // field search: Field:value
        const re = wild(v);
        fn = (c, n, nt) => {
          const idx = nt ? nt.fields.findIndex((f) => f.toLowerCase() === tk.key) : -1;
          if (idx < 0) return noteText(n).includes(fold(tk.key + ':' + v));
          return re.test(stripHtml(n.flds[idx] || ''));
        };
      }
    }
    return (c, n, nt) => fn(c, n, nt) !== tk.neg;
  });
  const res = [];
  for (const c of col.cards.values()) {
    const n = col.notes.get(c.nid);
    if (!n) continue;
    const nt = col.notetypes.get(n.mid);
    if (tests.every((f) => f(c, n, nt))) res.push(c);
  }
  return res;
}

function sortField(n) {
  const nt = col.notetypes.get(n.mid);
  return stripHtml(stripMedia(n.flds[nt?.sortf || 0] || ''));
}

function dueText(c) {
  if (c.susp) return '(pozastaveno)';
  if (c.type === 0) return `Nová #${c.due}`;
  if (c.type === 2) return fmtDate(C.dayStartMsFor(c.due));
  return fmtDate(c.due);
}

// ---------- browser view ----------
export function browseView(root, params = {}) {
  setTop({ title: 'Procházet' });
  clear(root);
  let query = params.query ?? (col.settings.lastSearch || '');
  let mode = col.settings.browseMode || 'cards';
  let limit = 300;
  const input = h('input', { class: 'input search', type: 'search', placeholder: 'Hledat (např. deck:Anatomie tag:kosti is:due)', value: query });
  const list = h('div', { class: 'browse-list' });
  const info = h('div', { class: 'muted small' });
  const modeSel = h('select', { class: 'input', value: mode, onchange: () => { mode = modeSel.value; col.settings.browseMode = mode; C.saveSettings(); run(); } },
    h('option', { value: 'cards' }, 'Karty'), h('option', { value: 'notes' }, 'Poznámky'));
  modeSel.value = mode;
  const help = h('button', { class: 'btn', onclick: () => searchHelp() }, '?');
  root.append(h('div', { class: 'page' },
    h('div', { class: 'row gap' }, input, modeSel, help),
    info, list));

  let timer;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { limit = 300; run(); }, 250); });

  function run() {
    query = input.value;
    col.settings.lastSearch = query;
    C.saveSettings();
    let cards = search(query);
    if (mode === 'notes') {
      const seen = new Set();
      cards = cards.filter((c) => (seen.has(c.nid) ? false : seen.add(c.nid)));
    }
    cards.sort((a, b) => a.nid - b.nid || a.ord - b.ord);
    info.textContent = `${cards.length} ${mode === 'notes' ? 'poznámek' : 'karet'}`;
    clear(list);
    for (const c of cards.slice(0, limit)) {
      const n = col.notes.get(c.nid);
      const nt = col.notetypes.get(n.mid);
      const deck = col.decks.get(c.did);
      list.append(h('button', {
        class: 'browse-item' + (c.susp ? ' susp' : '') + (c.flags ? ' flag' + c.flags : ''),
        onclick: () => openEditor(c.nid, { cardId: c.id, onSave: run, onDelete: run }),
      },
      h('div', { class: 'bi-main' }, sortField(n) || '(prázdné)'),
      h('div', { class: 'bi-meta' },
        h('span', {}, mode === 'notes' ? nt?.name : nt?.templates[c.ord]?.name || (nt?.kind === 1 ? `Cloze ${c.ord + 1}` : '')),
        h('span', {}, deck?.name || ''),
        h('span', {}, dueText(c)),
        c.type === 2 ? h('span', {}, `${c.ivl} d, ${Math.round(c.factor / 10)} %`) : null)));
    }
    if (cards.length > limit) list.append(h('button', { class: 'btn', onclick: () => { limit += 500; run(); } }, 'Zobrazit další'));
  }
  run();
}

function searchHelp() {
  modal([
    h('h3', {}, 'Vyhledávání'),
    h('div', { class: 'help', html: `
      <p><code>slovo</code> – text v libovolném poli (bez ohledu na diakritiku)</p>
      <p><code>"dvě slova"</code> – přesná fráze</p>
      <p><code>deck:Anatomie</code>, <code>deck:Anat*</code> – balíček (včetně podbalíčků)</p>
      <p><code>tag:kosti</code> – štítek</p>
      <p><code>is:new</code>, <code>is:learn</code>, <code>is:review</code>, <code>is:due</code>, <code>is:suspended</code>, <code>is:buried</code></p>
      <p><code>flag:1</code> – příznak (1 červený … 7 fialový)</p>
      <p><code>card:1</code>, <code>note:Základní</code> – šablona / typ poznámky</p>
      <p><code>Pole:hodnota</code> – obsah konkrétního pole, * jako zástupný znak</p>
      <p><code>prop:ivl&gt;=10</code>, <code>prop:lapses&gt;3</code>, <code>prop:due=1</code></p>
      <p><code>-výraz</code> – negace</p>` }),
    h('div', { class: 'modal-buttons' }, h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.modal-back').remove() }, 'OK')),
  ]);
}

// ---------- field editor ----------
function fieldEditor(names, values, { cloze = false, onSubmit } = {}) {
  const wrap = h('div', { class: 'fields' });
  const editors = [];
  let lastFocused = null;

  const exec = (cmd, arg) => { document.execCommand(cmd, false, arg); };
  const toolbar = h('div', { class: 'toolbar' },
    h('button', { class: 'tb', title: 'Tučně (⌘B)', onmousedown: (e) => { e.preventDefault(); exec('bold'); } }, h('b', {}, 'B')),
    h('button', { class: 'tb', title: 'Kurzíva (⌘I)', onmousedown: (e) => { e.preventDefault(); exec('italic'); } }, h('i', {}, 'I')),
    h('button', { class: 'tb', title: 'Podtržení (⌘U)', onmousedown: (e) => { e.preventDefault(); exec('underline'); } }, h('u', {}, 'U')),
    h('button', { class: 'tb', title: 'Horní index', onmousedown: (e) => { e.preventDefault(); exec('superscript'); } }, 'x²'),
    h('button', { class: 'tb', title: 'Dolní index', onmousedown: (e) => { e.preventDefault(); exec('subscript'); } }, 'x₂'),
    h('button', { class: 'tb', title: 'Odebrat formátování', onmousedown: (e) => { e.preventDefault(); exec('removeFormat'); } }, '⌫'),
    cloze ? h('button', { class: 'tb', title: 'Cloze (⌘⇧C)', onmousedown: (e) => { e.preventDefault(); insertCloze(); } }, '[…]') : null,
    h('label', { class: 'tb', title: 'Vložit obrázek / zvuk' }, '📎', h('input', { type: 'file', accept: 'image/*,audio/*,video/*', style: { display: 'none' }, onchange: (e) => attachFile(e.target) })),
  );

  function insertCloze(sameNumber = false) {
    const all = editors.map((e) => e.html()).join(' ');
    let max = 0;
    for (const m of all.matchAll(/\{\{c(\d+)::/g)) max = Math.max(max, Number(m[1]));
    const n = sameNumber ? Math.max(1, max) : max + 1;
    const sel = window.getSelection();
    const text = sel && sel.rangeCount ? sel.toString() : '';
    exec('insertText', `{{c${n}::${text}}}`);
  }

  async function attachFile(inp) {
    const f = inp.files[0];
    inp.value = '';
    if (!f) return;
    const target = lastFocused || editors[0];
    let name = f.name.normalize('NFC').replace(/[\\/:*?"<>|]/g, '_');
    if (hasMedia(name)) name = Date.now() + '-' + name;
    await db.put('media', { name, blob: new Blob([await f.arrayBuffer()], { type: f.type || mimeFor(name) }) });
    addMediaName(name);
    await prefetch([`src="${name}"`]);
    target.focusEnd();
    if (f.type.startsWith('image/')) exec('insertHTML', `<img src="${escapeHtml(name)}">`);
    else exec('insertText', `[sound:${name}]`);
  }

  // display images in the editor via blob URLs, but keep plain names in stored HTML
  const toDisplay = (html) => html.replace(/(<img[^>]*?\bsrc=)(["'])(.*?)\2/gi, (a, p, q, v) => {
    const u = mediaUrl(v.normalize('NFC')) || mediaUrl(decodeURIComponentSafe(v));
    return u ? `${p}"${u}" data-name="${escapeHtml(v)}"` : a;
  });
  const fromDisplay = (el) => {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('img[data-name]').forEach((img) => { img.setAttribute('src', img.dataset.name); img.removeAttribute('data-name'); });
    return clone.innerHTML.replace(/^(<br>)+$/, '');
  };

  names.forEach((name, i) => {
    const ed = h('div', { class: 'field-input', contenteditable: 'true' });
    const ta = h('textarea', { class: 'field-html', style: { display: 'none' }, spellcheck: 'false' });
    let htmlMode = false;
    const toggle = h('button', { class: 'html-toggle', title: 'Upravit HTML', onclick: () => {
      htmlMode = !htmlMode;
      if (htmlMode) { ta.value = fromDisplay(ed); ta.style.display = ''; ed.style.display = 'none'; ta.focus(); }
      else { ed.innerHTML = toDisplay(ta.value); ta.style.display = 'none'; ed.style.display = ''; }
      toggle.classList.toggle('on', htmlMode);
    } }, '</>');
    const api = {
      html: () => (htmlMode ? ta.value : fromDisplay(ed)),
      focusEnd: () => {
        ed.focus();
        const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      },
      set: (v) => { ed.innerHTML = toDisplay(v); ta.value = v; },
    };
    prefetch([values[i] || '']).then(() => api.set(values[i] || ''));
    ed.addEventListener('focus', () => { lastFocused = api; });
    ed.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && onSubmit) { e.preventDefault(); onSubmit(); }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c' && cloze) { e.preventDefault(); insertCloze(e.altKey); }
    });
    ta.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && onSubmit) { e.preventDefault(); onSubmit(); } });
    ed.addEventListener('paste', (e) => {
      // paste images from clipboard
      const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        const f = item.getAsFile();
        const fake = { files: [new File([f], `paste-${Date.now()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })], value: '' };
        lastFocused = api;
        attachFile(fake);
      }
    });
    editors.push(api);
    wrap.append(h('div', { class: 'field' }, h('div', { class: 'field-label' }, h('span', {}, name), toggle), ed, ta));
  });
  return { el: h('div', {}, toolbar, wrap), values: () => editors.map((e) => e.html()), editors };
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s).normalize('NFC'); } catch { return s; } }

function deckSelect(selectedId) {
  const sel = h('select', { class: 'input' },
    [...col.decks.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs')).map((d) => h('option', { value: d.id }, d.name)));
  sel.value = String(selectedId);
  return sel;
}

// ---------- editor modal ----------
export function openEditor(nid, { cardId, onSave, onDelete } = {}) {
  const note = col.notes.get(nid);
  if (!note) return;
  const nt = col.notetypes.get(note.mid);
  const cards = [...col.cards.values()].filter((c) => c.nid === nid).sort((a, b) => a.ord - b.ord);
  const card = cards.find((c) => c.id === cardId) || cards[0];
  const fe = fieldEditor(nt.fields, note.flds, { cloze: nt.kind === 1, onSubmit: () => save() });
  const tags = h('input', { class: 'input', value: note.tags.join(' '), placeholder: 'Štítky oddělené mezerou' });
  const deckSel = deckSelect(card?.did);
  let m;

  async function save() {
    note.flds = fe.values();
    note.tags = tags.value.trim().split(/\s+/).filter(Boolean);
    const added = await C.saveNote(note);
    const did = Number(deckSel.value);
    if (card && did !== card.did) {
      card.did = did;
      await C.saveCards([card]);
    }
    if (added.length) toast(`Přidáno nových karet: ${added.length}`);
    else toast('Uloženo.');
    m.close();
    onSave && onSave();
  }

  const cardActions = () => actionSheet('Akce', [
    card && { label: card.susp ? 'Zrušit pozastavení karty' : 'Pozastavit kartu', action: async () => { card.susp = !card.susp; await C.saveCards([card]); toast('Hotovo.'); onSave && onSave(); } },
    card && { label: 'Zapomenout (vrátit mezi nové)', action: async () => {
      if (await confirmDialog('Vrátit kartu mezi nové? Průběh opakování se smaže.', { ok: 'Zapomenout' })) { C.forgetCard(card); await C.saveCards([card]); toast('Karta je opět nová.'); onSave && onSave(); }
    } },
    card && { label: 'Přeplánovat na dnes', action: async () => {
      if (card.type === 2) { card.due = C.today(); } else if (card.type !== 0) card.due = Date.now();
      await C.saveCards([card]); toast('Karta je k opakování dnes.'); onSave && onSave();
    } },
    card && { label: 'Náhled karty', action: () => previewCard(card) },
    card && { label: 'Informace o kartě', action: () => showCardInfo(card.id) },
    { label: 'Smazat poznámku', danger: true, action: async () => {
      if (await confirmDialog(`Smazat poznámku a ${cards.length} ${cards.length === 1 ? 'kartu' : 'karet'}?`, { ok: 'Smazat', danger: true })) {
        await C.deleteNotes([nid]); m.close(); toast('Smazáno.'); onDelete && onDelete();
      }
    } },
  ]);

  m = modal([
    h('div', { class: 'modal-head' },
      h('h3', {}, 'Upravit poznámku'),
      h('span', { class: 'muted small' }, nt.name + (card ? ` · ${nt.kind === 1 ? 'Cloze ' + (card.ord + 1) : nt.templates[card.ord]?.name || ''}` : ''))),
    fe.el,
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Štítky'), tags),
    card ? h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Balíček karty'), deckSel) : null,
    h('div', { class: 'modal-buttons' },
      h('button', { class: 'btn', onclick: cardActions }, 'Další…'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => m.close() }, 'Zrušit'),
      h('button', { class: 'btn primary', onclick: save }, 'Uložit')),
  ], { wide: true });
}

export async function previewCard(card) {
  const note = col.notes.get(card.nid);
  const nt = col.notetypes.get(note.mid);
  const r = renderCard({ card, note, nt, deckName: col.decks.get(card.did)?.name || '' });
  const wrap = h('div', { class: 'preview-frame' });
  let side = 'q';
  const btn = h('button', { class: 'btn primary', onclick: () => show(side === 'q' ? 'a' : 'q') }, 'Otočit');
  const m = modal([wrap, h('div', { class: 'modal-buttons' }, btn, h('button', { class: 'btn', onclick: () => m.close() }, 'Zavřít'))], { wide: true });
  const frame = new CardFrame(wrap, { onKey: () => {}, onAvClick: () => {} });
  const night = isNight() && col.settings.cardNight;
  async function show(s) {
    side = s;
    const html = s === 'q' ? r.q.split(TYPE_MARKER).join('<input id="typeans" disabled>') : r.a.split(TYPE_MARKER).join(compareAnswer(r.expected, ''));
    await frame.show(html, { css: nt.css, ord: card.ord, night });
  }
  show('q');
}

export async function showCardInfo(cardId) {
  const c = col.cards.get(cardId);
  if (!c) return;
  const logs = (await db.revlogForCards([cardId])).sort((a, b) => a.id - b.id);
  const n = col.notes.get(c.nid);
  const nt = col.notetypes.get(n?.mid);
  const typeName = ['Nová', 'Učení', 'Opakování', 'Znovu učení'][c.type];
  const row = (k, v) => h('tr', {}, h('th', {}, k), h('td', {}, v));
  const easeName = ['', 'Znovu', 'Těžké', 'Dobré', 'Snadné'];
  const logType = ['Učení', 'Opakování', 'Znovu učení', 'Filtrované', 'Ruční', 'Přeplánování'];
  const m = modal([
    h('h3', {}, 'Informace o kartě'),
    h('table', { class: 'info-table' },
      row('Přidáno', fmtDate(c.nid)),
      row('Stav', typeName + (c.susp ? ' (pozastaveno)' : '')),
      row('Termín', dueText(c)),
      row('Interval', c.type === 2 ? formatSpan(c.ivl * 86400, false) : '—'),
      row('Snadnost', c.factor ? Math.round(c.factor / 10) + ' %' : '—'),
      c.fsrs ? row('FSRS stabilita / obtížnost', `${c.fsrs.s.toFixed(1)} d / ${c.fsrs.d.toFixed(1)}`) : null,
      row('Opakování', c.reps),
      row('Chyby', c.lapses),
      row('Typ poznámky', nt?.name || ''),
      row('Balíček', col.decks.get(c.did)?.name || ''),
      row('ID karty / poznámky', `${c.id} / ${c.nid}`)),
    logs.length ? h('table', { class: 'info-table log' },
      h('tr', {}, h('th', {}, 'Datum'), h('th', {}, 'Typ'), h('th', {}, 'Hodnocení'), h('th', {}, 'Interval'), h('th', {}, 'Čas')),
      logs.map((l) => h('tr', {},
        h('td', {}, new Date(l.id).toLocaleString('cs-CZ')), h('td', {}, logType[l.type] || ''),
        h('td', { class: 'ease-c' + l.ease }, easeName[l.ease] || l.ease),
        h('td', {}, l.ivl > 0 ? formatSpan(l.ivl * 86400) : formatSpan(-l.ivl)),
        h('td', {}, (l.time / 1000).toFixed(1) + ' s')))) : h('p', { class: 'muted' }, 'Zatím bez opakování.'),
    h('div', { class: 'modal-buttons' }, h('button', { class: 'btn primary', onclick: () => m.close() }, 'Zavřít')),
  ], { wide: true });
}

// ---------- add view ----------
export function addView(root) {
  setTop({ title: 'Přidat poznámku' });
  clear(root);
  const nts = [...col.notetypes.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  let mid = col.notetypes.has(col.settings.lastMid) ? col.settings.lastMid : nts[0]?.id;
  let did = col.decks.has(col.settings.lastDid) ? col.settings.lastDid : [...col.decks.keys()][0];
  const ntSel = h('select', { class: 'input' }, nts.map((n) => h('option', { value: n.id }, n.name)));
  ntSel.value = String(mid);
  const deckSel = deckSelect(did);
  const tags = h('input', { class: 'input', placeholder: 'Štítky oddělené mezerou', value: col.settings.lastTags || '' });
  const holder = h('div');
  let fe;
  const build = () => {
    const nt = col.notetypes.get(mid);
    fe = fieldEditor(nt.fields, nt.fields.map(() => ''), { cloze: nt.kind === 1, onSubmit: add });
    clear(holder).append(fe.el);
  };
  ntSel.addEventListener('change', () => { mid = Number(ntSel.value); build(); });
  async function add() {
    try {
      did = Number(deckSel.value);
      const note = await C.addNote({ mid, did, flds: fe.values(), tags: tags.value.trim().split(/\s+/).filter(Boolean) });
      const n = [...col.cards.values()].filter((c) => c.nid === note.id).length;
      toast(`Přidáno (${n} ${n === 1 ? 'karta' : n < 5 ? 'karty' : 'karet'}).`);
      Object.assign(col.settings, { lastMid: mid, lastDid: did, lastTags: tags.value });
      C.saveSettings();
      build();
      fe.editors[0]?.focusEnd();
    } catch (e) {
      toast(e.message, 4000);
    }
  }
  build();
  root.append(h('div', { class: 'page narrow' },
    h('div', { class: 'grid2' },
      h('label', {}, h('div', { class: 'field-label' }, 'Typ poznámky'), ntSel),
      h('label', {}, h('div', { class: 'field-label' }, 'Balíček'), deckSel)),
    holder,
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Štítky'), tags),
    h('div', { class: 'row end' }, h('span', { class: 'muted small' }, '⌘↩ přidá poznámku'), h('button', { class: 'btn primary', onclick: add }, 'Přidat'))));
}
