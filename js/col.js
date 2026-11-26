// In-memory collection backed by IndexedDB.
import * as db from './db.js';
import { DEFAULT_CONF, normalizeConf, dayNum, dayStartMs, answerCard, FSRS_DEFAULT_W } from './scheduler.js';
import { cardOrdsFor } from './template.js';

export const DEFAULT_SETTINGS = {
  rollover: 4,
  autoplay: true,
  fsrs: false,
  fsrsW: '',
  showIntervals: true,
  showCounts: true,
  theme: 'auto',
  cardNight: true,
  newOrder: 'mix',
  learnAhead: 20,
  nextPos: 1,
  typeFocus: true,
};

export const col = {
  notes: new Map(), cards: new Map(), decks: new Map(), notetypes: new Map(), dconf: new Map(),
  settings: { ...DEFAULT_SETTINGS },
};

export async function load() {
  const [notes, cards, decks, nts, confs, settings] = await Promise.all([
    db.getAll('notes'), db.getAll('cards'), db.getAll('decks'), db.getAll('notetypes'), db.getAll('dconf'), db.metaGet('settings'),
  ]);
  col.notes = new Map(notes.map((x) => [x.id, x]));
  col.cards = new Map(cards.map((x) => [x.id, x]));
  col.decks = new Map(decks.map((x) => [x.id, x]));
  col.notetypes = new Map(nts.map((x) => [x.id, x]));
  col.dconf = new Map(confs.map((x) => [x.id, normalizeConf(x)]));
  col.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  if (!col.dconf.has(1)) { col.dconf.set(1, { ...DEFAULT_CONF }); await db.put('dconf', col.dconf.get(1)); }
  if (!col.decks.size) await ensureDeck('Výchozí');
  if (!col.notetypes.size) await addStockNotetypes();
}

export const saveSettings = () => db.metaSet('settings', col.settings);
export const now = () => Date.now();
export const today = () => dayNum(Date.now(), col.settings.rollover);
export const dayStartMsFor = (day) => dayStartMs(day, col.settings.rollover);
export const endOfToday = () => dayStartMs(today() + 1, col.settings.rollover);

export function fsrsWeights() {
  const s = (col.settings.fsrsW || '').trim();
  if (!s) return FSRS_DEFAULT_W;
  const w = s.split(/[\s,]+/).map(Number).filter((x) => !Number.isNaN(x));
  return w.length >= 19 ? w : FSRS_DEFAULT_W;
}

// ---------- ids ----------
let lastId = 0;
export function newId() {
  let id = Date.now();
  if (id <= lastId) id = lastId + 1;
  lastId = id;
  return id;
}
function guid() {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~';
  let s = '';
  const r = crypto.getRandomValues(new Uint8Array(10));
  for (const b of r) s += chars[b % chars.length];
  return s;
}

// ---------- decks ----------
export const deckByName = (name) => [...col.decks.values()].find((d) => d.name.toLowerCase() === name.toLowerCase());
export const deckConf = (deck) => col.dconf.get(deck?.confId) || col.dconf.get(1) || DEFAULT_CONF;
export const parentName = (name) => (name.includes('::') ? name.slice(0, name.lastIndexOf('::')) : null);

export async function ensureDeck(name, confId = 1) {
  name = name.split('::').map((p) => p.trim()).filter(Boolean).join('::') || 'Výchozí';
  let d = deckByName(name);
  if (d) return d;
  const parent = parentName(name);
  if (parent) await ensureDeck(parent, confId);
  d = { id: newId(), name, confId, collapsed: false, today: null };
  col.decks.set(d.id, d);
  await db.put('decks', d);
  return d;
}

export function deckChildren(deck) {
  const prefix = deck ? deck.name + '::' : '';
  return [...col.decks.values()]
    .filter((d) => (deck ? d.name.startsWith(prefix) && !d.name.slice(prefix.length).includes('::') : !d.name.includes('::')))
    .sort((a, b) => a.name.localeCompare(b.name, 'cs'));
}

export function deckSubtreeIds(deck) {
  const ids = new Set([deck.id]);
  const prefix = deck.name + '::';
  for (const d of col.decks.values()) if (d.name.startsWith(prefix)) ids.add(d.id);
  return ids;
}

export function deckAncestors(deck) {
  const out = [];
  let p = parentName(deck.name);
  while (p) { const d = deckByName(p); if (d) out.push(d); p = parentName(p); }
  return out;
}

export function todayDone(deck) {
  const t = today();
  if (!deck.today || deck.today.day !== t) deck.today = { day: t, new: 0, rev: 0, extraNew: 0, extraRev: 0 };
  return deck.today;
}
function remaining(deck, kind) {
  const c = deckConf(deck);
  const t = todayDone(deck);
  const lim = kind === 'new' ? c.new.perDay + (t.extraNew || 0) : c.rev.perDay + (t.extraRev || 0);
  return Math.max(0, lim - (kind === 'new' ? t.new : t.rev));
}

export async function renameDeck(deck, newName) {
  newName = newName.split('::').map((p) => p.trim()).filter(Boolean).join('::');
  if (!newName) return;
  const old = deck.name;
  const changed = [];
  for (const d of col.decks.values()) {
    if (d.name === old || d.name.startsWith(old + '::')) {
      d.name = newName + d.name.slice(old.length);
      changed.push(d);
    }
  }
  await db.put('decks', changed);
  const parent = parentName(newName);
  if (parent) await ensureDeck(parent);
}

export async function deleteDeck(deck) {
  const ids = deckSubtreeIds(deck);
  const cardIds = [...col.cards.values()].filter((c) => ids.has(c.did)).map((c) => c.id);
  await removeCards(cardIds);
  for (const id of ids) col.decks.delete(id);
  await db.del('decks', [...ids]);
  if (!col.decks.size) await ensureDeck('Výchozí');
}

// ---------- counts & queues ----------
function bucketCards(deckIds) {
  const t = today();
  const eod = endOfToday();
  const res = new Map();
  for (const id of deckIds) res.set(id, { new: [], rev: [], learn: [] });
  for (const c of col.cards.values()) {
    const b = res.get(c.did);
    if (!b || c.susp || (c.bury && c.bury >= t)) continue;
    if (c.type === 0) b.new.push(c);
    else if (c.type === 2) { if (c.due <= t) b.rev.push(c); }
    else if (c.due < eod) b.learn.push(c);
  }
  return res;
}

// Counts for deck list: { new, learn, rev } respecting per-deck limits (Anki v2 style).
export function deckTreeCounts() {
  const buckets = bucketCards(new Set(col.decks.keys()));
  const memo = new Map();
  const calc = (deck) => {
    if (memo.has(deck.id)) return memo.get(deck.id);
    const b = buckets.get(deck.id);
    let n = b.new.length, r = b.rev.length, l = b.learn.length;
    for (const ch of deckChildren(deck)) {
      const cc = calc(ch);
      n += cc.new; r += cc.rev; l += cc.learn;
    }
    const res = { new: Math.min(n, remaining(deck, 'new')), rev: Math.min(r, remaining(deck, 'rev')), learn: l };
    memo.set(deck.id, res);
    return res;
  };
  for (const d of col.decks.values()) calc(d);
  return memo;
}

export function deckTotals(deck) {
  const ids = deckSubtreeIds(deck);
  let total = 0, newC = 0, susp = 0;
  for (const c of col.cards.values()) {
    if (!ids.has(c.did)) continue;
    total++;
    if (c.type === 0) newC++;
    if (c.susp) susp++;
  }
  return { total, new: newC, susp };
}

function idHash(id) {
  let x = (id % 2147483647) ^ 0x5bd1e995;
  x = Math.imul(x ^ (x >>> 15), 2246822507);
  return (x ^ (x >>> 13)) >>> 0;
}

export function buildQueues(deck) {
  const ids = deckSubtreeIds(deck);
  const buckets = bucketCards(ids);
  const gather = (d, kind, limit) => {
    limit = Math.min(limit, remaining(d, kind));
    const out = [];
    const own = buckets.get(d.id)[kind];
    if (kind === 'new') own.sort((a, b) => a.due - b.due || a.ord - b.ord);
    else own.sort((a, b) => a.due - b.due || idHash(a.id) - idHash(b.id));
    for (const c of own) { if (out.length >= limit) break; out.push(c.id); }
    for (const ch of deckChildren(d)) {
      if (out.length >= limit) break;
      out.push(...gather(ch, kind, limit - out.length));
    }
    return out;
  };
  const rev = gather(deck, 'rev', 99999);
  // shuffle reviews of the same due day across subdecks
  const t = today();
  rev.sort((a, b) => {
    const ca = col.cards.get(a), cb = col.cards.get(b);
    return Math.max(ca.due, t - 0) - Math.max(cb.due, t - 0) || idHash(a) - idHash(b);
  });
  return { newQ: gather(deck, 'new', 99999), revQ: rev, deckIds: ids };
}

export function learningCards(deckIds, cutoff) {
  const t = today();
  const out = [];
  for (const c of col.cards.values()) {
    if ((c.type === 1 || c.type === 3) && deckIds.has(c.did) && !c.susp && !(c.bury && c.bury >= t) && c.due <= cutoff) out.push(c);
  }
  return out.sort((a, b) => a.due - b.due);
}

export function schedCtx(card) {
  const deck = col.decks.get(card.did);
  return {
    now: Date.now(), today: today(), rollover: col.settings.rollover,
    conf: deckConf(deck), useFsrs: col.settings.fsrs, w: fsrsWeights(),
  };
}

export async function answer(card, ease, timeMs) {
  const ctx = schedCtx(card);
  const before = { ...card };
  const { card: updated, log, leech } = answerCard(card, ease, ctx);
  log.time = Math.min(timeMs, 60000);
  if (log.id <= (answer.lastLog || 0)) log.id = answer.lastLog + 1;
  answer.lastLog = log.id;
  // daily counters
  const deck = col.decks.get(card.did);
  const kind = before.type === 0 ? 'new' : before.type === 2 ? 'rev' : null;
  const touched = [];
  const snapshots = [];
  if (deck && kind) {
    for (const d of [deck, ...deckAncestors(deck)]) {
      snapshots.push([d.id, { ...todayDone(d) }]);
      todayDone(d)[kind] += 1;
      touched.push(d);
    }
  }
  let note = null;
  if (leech) {
    note = col.notes.get(card.nid);
    if (note && !note.tags.includes('leech')) { note.tags.push('leech'); await db.put('notes', note); }
    if (ctx.conf.lapse.leechAction === 0) updated.susp = true;
  }
  col.cards.set(updated.id, updated);
  // persist in the background so the next card shows immediately
  Promise.all([db.put('cards', updated), db.put('revlog', log), touched.length ? db.put('decks', touched) : null])
    .catch((e) => { console.error(e); window.dispatchEvent(new CustomEvent('ankipad-error', { detail: e })); });
  return { before, log, snapshots, leech, suspended: leech && updated.susp };
}

export async function undoAnswer(u) {
  col.cards.set(u.before.id, u.before);
  const decks = [];
  for (const [id, snap] of u.snapshots) {
    const d = col.decks.get(id);
    if (d) { d.today = snap; decks.push(d); }
  }
  await Promise.all([db.put('cards', u.before), db.del('revlog', u.log.id), decks.length ? db.put('decks', decks) : null]);
}

// ---------- card/note edits ----------
export async function saveCards(cards) {
  for (const c of cards) { c.mod = Date.now(); col.cards.set(c.id, c); }
  await db.put('cards', cards);
}

export async function saveNote(note) {
  note.mod = Date.now();
  col.notes.set(note.id, note);
  await db.put('notes', note);
  // generate any missing cards (e.g. new cloze numbers)
  const nt = col.notetypes.get(note.mid);
  if (!nt) return [];
  const existing = [...col.cards.values()].filter((c) => c.nid === note.id);
  const have = new Set(existing.map((c) => c.ord));
  const did = existing[0]?.did;
  const added = [];
  for (const ord of cardOrdsFor(note, nt)) {
    if (!have.has(ord)) added.push(newCard(note.id, did || [...col.decks.keys()][0], ord));
  }
  if (added.length) await saveCards(added);
  return added;
}

function newCard(nid, did, ord) {
  const c = {
    id: newId(), nid, did, ord, mod: Date.now(), type: 0, due: col.settings.nextPos++, ivl: 0, factor: 0,
    reps: 0, lapses: 0, left: 0, flags: 0, susp: false, bury: 0, fsrs: null, lastReview: 0,
  };
  saveSettings();
  return c;
}

export async function addNote({ mid, did, flds, tags }) {
  const nt = col.notetypes.get(mid);
  const note = { id: newId(), guid: guid(), mid, mod: Date.now(), tags, flds };
  const ords = cardOrdsFor(note, nt);
  if (!ords.length) throw new Error(nt.kind === 1 ? 'Poznámka neobsahuje žádné cloze ({{c1::…}}).' : 'Z této poznámky by nevznikla žádná karta – vyplňte první pole.');
  col.notes.set(note.id, note);
  await db.put('notes', note);
  await saveCards(ords.map((o) => newCard(note.id, did, o)));
  return note;
}

export async function removeCards(cardIds) {
  const ids = new Set(cardIds);
  const nids = new Set();
  for (const id of ids) { const c = col.cards.get(id); if (c) nids.add(c.nid); col.cards.delete(id); }
  const revKeys = await db.revlogKeysForCards([...ids]);
  await Promise.all([db.del('cards', [...ids]), db.del('revlog', revKeys)]);
  // delete notes left without cards
  const orphan = [...nids].filter((nid) => ![...col.cards.values()].some((c) => c.nid === nid));
  for (const nid of orphan) col.notes.delete(nid);
  await db.del('notes', orphan);
}

export async function deleteNotes(nids) {
  const set = new Set(nids);
  await removeCards([...col.cards.values()].filter((c) => set.has(c.nid)).map((c) => c.id));
}

export function forgetCard(c) {
  Object.assign(c, { type: 0, due: col.settings.nextPos++, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0, fsrs: null, lastReview: 0 });
  saveSettings();
}

// ---------- import ----------
export async function importPackage(pkg, progress = () => {}) {
  const stats = { notes: 0, updated: 0, cards: 0, media: pkg.media.length, skipped: 0 };
  progress('Ukládám typy poznámek…');
  const ntMap = new Map();
  const nts = [];
  for (const nt of pkg.notetypes) {
    const ex = col.notetypes.get(nt.id);
    let id = nt.id;
    if (ex && ex.fields.length !== nt.fields.length) id = newId();
    const merged = { ...nt, id };
    ntMap.set(nt.id, id);
    col.notetypes.set(id, merged);
    nts.push(merged);
  }
  await db.put('notetypes', nts);

  const confMap = new Map();
  const confs = [];
  for (const c of pkg.dconf) {
    if (c.id === 1 && col.dconf.has(1)) { confMap.set(1, 1); continue; }
    let id = c.id;
    const ex = col.dconf.get(id);
    if (ex && ex.name !== c.name) id = newId();
    confMap.set(c.id, id);
    if (!col.dconf.has(id)) { const nc = { ...c, id }; col.dconf.set(id, nc); confs.push(nc); }
  }
  await db.put('dconf', confs);

  const deckMap = new Map();
  const usedDecks = new Set(pkg.cards.map((c) => c.did));
  const pkgDecks = [...pkg.decks].sort((a, b) => a.name.length - b.name.length);
  for (const d of pkgDecks) {
    const hasCards = [...usedDecks].some((id) => {
      const dd = pkg.decks.find((x) => x.id === id);
      return dd && (dd.name === d.name || dd.name.startsWith(d.name + '::'));
    });
    if (!hasCards || d.dyn) continue;
    const local = await ensureDeck(d.name, confMap.get(d.confId) || 1);
    deckMap.set(d.id, local.id);
  }
  let fallbackDeck = null;
  const deckFor = async (did) => {
    if (deckMap.has(did)) return deckMap.get(did);
    fallbackDeck ||= await ensureDeck('Importováno');
    return fallbackDeck.id;
  };

  progress('Ukládám poznámky…');
  const byGuid = new Map([...col.notes.values()].map((n) => [n.guid, n]));
  const noteMap = new Map();
  const newNotes = [];
  for (const n of pkg.notes) {
    const mid = ntMap.get(n.mid) ?? n.mid;
    const ex = byGuid.get(n.guid);
    if (ex) {
      noteMap.set(n.id, { id: ex.id, existing: true });
      if (n.mod > ex.mod && ex.mid === mid) {
        ex.flds = n.flds; ex.tags = n.tags; ex.mod = n.mod;
        newNotes.push(ex); stats.updated++;
      }
      continue;
    }
    let id = n.id;
    if (col.notes.has(id)) id = newId();
    const note = { ...n, id, mid };
    col.notes.set(id, note);
    byGuid.set(note.guid, note);
    noteMap.set(n.id, { id, existing: false });
    newNotes.push(note);
    stats.notes++;
  }
  await db.put('notes', newNotes);

  progress('Ukládám karty…');
  const minNewDue = Math.min(...pkg.cards.filter((c) => c.type === 0).map((c) => c.due), Infinity);
  const startPos = col.settings.nextPos;
  let maxPos = startPos;
  const cardMap = new Map();
  const newCards = [];
  const existingKeys = new Set([...col.cards.values()].map((c) => c.nid + ':' + c.ord));
  for (const c of pkg.cards) {
    const nm = noteMap.get(c.nid);
    if (!nm) continue;
    if (nm.existing && existingKeys.has(nm.id + ':' + c.ord)) { stats.skipped++; continue; }
    let id = c.id;
    if (col.cards.has(id)) id = newId();
    const card = { ...c, id, nid: nm.id, did: await deckFor(c.did) };
    if (card.type === 0) {
      card.due = startPos + (c.due - minNewDue);
      maxPos = Math.max(maxPos, card.due + 1);
    }
    cardMap.set(c.id, id);
    col.cards.set(id, card);
    newCards.push(card);
    stats.cards++;
  }
  col.settings.nextPos = maxPos;
  await saveSettings();
  for (let i = 0; i < newCards.length; i += 2000) await db.put('cards', newCards.slice(i, i + 2000));

  const logs = pkg.revlog.filter((r) => cardMap.has(r.cid)).map((r) => ({ ...r, cid: cardMap.get(r.cid) }));
  for (let i = 0; i < logs.length; i += 5000) await db.put('revlog', logs.slice(i, i + 5000));

  progress('Ukládám média…');
  for (let i = 0; i < pkg.media.length; i += 50) await db.put('media', pkg.media.slice(i, i + 50));
  return stats;
}

// ---------- stock note types ----------
const STOCK_CSS = `.card {
  font-family: arial;
  font-size: 20px;
  line-height: 1.5;
  text-align: center;
  color: black;
  background-color: white;
}
`;

async function addStockNotetypes() {
  const base = newId();
  const list = [
    {
      id: base, name: 'Základní', kind: 0, sortf: 0, css: STOCK_CSS, fields: ['Přední strana', 'Zadní strana'],
      templates: [{ name: 'Karta 1', ord: 0, qfmt: '{{Přední strana}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Zadní strana}}' }],
    },
    {
      id: base + 1, name: 'Základní (a obrácená karta)', kind: 0, sortf: 0, css: STOCK_CSS, fields: ['Přední strana', 'Zadní strana'],
      templates: [
        { name: 'Karta 1', ord: 0, qfmt: '{{Přední strana}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Zadní strana}}' },
        { name: 'Karta 2', ord: 1, qfmt: '{{Zadní strana}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Přední strana}}' },
      ],
    },
    {
      id: base + 2, name: 'Základní (napsat odpověď)', kind: 0, sortf: 0, css: STOCK_CSS, fields: ['Přední strana', 'Zadní strana'],
      templates: [{ name: 'Karta 1', ord: 0, qfmt: '{{Přední strana}}\n\n{{type:Zadní strana}}', afmt: '{{Přední strana}}\n\n<hr id=answer>\n\n{{type:Zadní strana}}' }],
    },
    {
      id: base + 3, name: 'Doplňovačka (cloze)', kind: 1, sortf: 0,
      css: STOCK_CSS + '.cloze {\n  font-weight: bold;\n  color: blue;\n}\n.nightMode .cloze {\n  color: lightblue;\n}\n',
      fields: ['Text', 'Navíc'],
      templates: [{ name: 'Doplňovačka', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Navíc}}' }],
    },
  ];
  for (const nt of list) col.notetypes.set(nt.id, nt);
  await db.put('notetypes', list);
}

// ---------- backup ----------
export async function exportBackup(progress = () => {}) {
  progress('Připravuji zálohu…');
  const data = {
    version: 1, exported: Date.now(), settings: col.settings,
    notes: [...col.notes.values()], cards: [...col.cards.values()], decks: [...col.decks.values()],
    notetypes: [...col.notetypes.values()], dconf: [...col.dconf.values()], revlog: await db.getAll('revlog'),
  };
  const files = { 'collection.json': fflate.strToU8(JSON.stringify(data)) };
  const media = await db.getAll('media');
  for (const m of media) files['media/' + m.name] = [new Uint8Array(await m.blob.arrayBuffer()), { level: 0 }];
  progress('Komprimuji…');
  return new Blob([fflate.zipSync(files, { level: 6 })], { type: 'application/zip' });
}

export async function restoreBackup(buf, progress = () => {}) {
  progress('Rozbaluji zálohu…');
  const files = fflate.unzipSync(new Uint8Array(buf));
  if (!files['collection.json']) throw new Error('Toto není záloha AnkiPad.');
  const data = JSON.parse(fflate.strFromU8(files['collection.json']));
  for (const s of [...db.STORES, 'media']) await db.clear(s);
  progress('Obnovuji data…');
  for (const s of db.STORES) {
    const items = data[s] || [];
    for (let i = 0; i < items.length; i += 5000) await db.put(s, items.slice(i, i + 5000));
  }
  const { mimeFor } = await import('./importer.js');
  const media = [];
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.startsWith('media/') || path === 'media/') continue;
    const name = path.slice(6);
    media.push({ name, blob: new Blob([bytes], { type: mimeFor(name) }) });
  }
  for (let i = 0; i < media.length; i += 50) await db.put('media', media.slice(i, i + 50));
  await db.metaSet('settings', data.settings || {});
  await load();
}

export async function wipeAll() {
  for (const s of [...db.STORES, 'media']) await db.clear(s);
  await db.metaSet('settings', { ...DEFAULT_SETTINGS });
  await load();
}
