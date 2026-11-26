// Review screen.
import * as C from './col.js';
import { col } from './col.js';
import { renderCard, TYPE_MARKER, typeInputHtml, compareAnswer } from './template.js';
import { CardFrame, playSounds, stopAudio, prefetch } from './cardview.js';
import { nextIntervalLabel } from './scheduler.js';
import { h, clear, toast, actionSheet, confirmDialog } from './ui.js';
import { openEditor } from './browse.js';
import { setTop, back, isNight } from './app.js';

// Only real digits count (on the Czech layout that means holding Shift), so + ě š č never rate a card.
function digitOf(e) {
  return /^[0-9]$/.test(e.key) ? Number(e.key) : 0;
}
function codeDigit(e) {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code || '');
  return m ? Number(m[1]) : 0;
}

const EASE_LABELS = ['Znovu', 'Těžké', 'Dobré', 'Snadné'];

export class Reviewer {
  constructor(root, deck) {
    this.root = root;
    this.deck = deck;
    const q = C.buildQueues(deck);
    this.newQ = q.newQ;
    this.revQ = q.revQ;
    this.ids = q.deckIds;
    this.undoStack = [];
    this.revSinceNew = 0;
    this.card = null;
    this.render();
    this.keyHandler = (e) => this.onKey(e, false);
    document.addEventListener('keydown', this.keyHandler);
    this.nextCard();
  }

  destroy() {
    document.removeEventListener('keydown', this.keyHandler);
    stopAudio();
  }

  render() {
    clear(this.root);
    this.countsEl = h('div', { class: 'study-counts' });
    this.frameWrap = h('div', { class: 'frame-wrap' });
    this.bottom = h('div', { class: 'study-bottom' });
    this.root.append(this.frameWrap, this.bottom);
    this.frame = new CardFrame(this.frameWrap, {
      onKey: (e) => this.onKey(e, true),
      onAvClick: (i) => this.sounds && playSounds([this.sounds[i]]),
    });
    setTop({
      title: this.deck.name.split('::').pop(),
      back: true,
      actions: [
        this.countsEl,
        h('button', { class: 'icon-btn', title: 'Zpět (Z)', onclick: () => this.undo() }, '↶'),
        h('button', { class: 'icon-btn', title: 'Upravit (E)', onclick: () => this.edit() }, '✎'),
        h('button', { class: 'icon-btn', title: 'Další', onclick: () => this.more() }, '⋯'),
      ],
    });
  }

  // ---------- queue ----------
  validNew(id) {
    const c = col.cards.get(id);
    return c && c.type === 0 && !c.susp && !(c.bury && c.bury >= C.today()) && this.ids.has(c.did);
  }
  validRev(id) {
    const c = col.cards.get(id);
    return c && c.type === 2 && c.due <= C.today() && !c.susp && !(c.bury && c.bury >= C.today()) && this.ids.has(c.did);
  }
  clean() {
    this.newQ = this.newQ.filter((id) => this.validNew(id));
    this.revQ = this.revQ.filter((id) => this.validRev(id));
  }

  pick() {
    this.clean();
    const now = Date.now();
    const learn = C.learningCards(this.ids, now);
    const lastId = this.lastCardId;
    if (learn.length) {
      const l = learn.find((c) => c.id !== lastId) || learn[0];
      if (l.id !== lastId || (!this.revQ.length && !this.newQ.length)) return { card: l, from: 'learn' };
    }
    const order = col.settings.newOrder;
    const hasNew = this.newQ.length > 0, hasRev = this.revQ.length > 0;
    let takeNew = false;
    if (hasNew && !hasRev) takeNew = true;
    else if (hasNew && hasRev) {
      if (order === 'before') takeNew = true;
      else if (order === 'mix') takeNew = this.revSinceNew >= Math.max(1, Math.floor(this.revQ.length / this.newQ.length));
    }
    if (takeNew) return { card: col.cards.get(this.newQ[0]), from: 'new' };
    if (hasRev) return { card: col.cards.get(this.revQ[0]), from: 'rev' };
    if (learn.length) return { card: learn[0], from: 'learn' };
    const ahead = C.learningCards(this.ids, now + col.settings.learnAhead * 60000);
    if (ahead.length) return { card: ahead[0], from: 'learn' };
    return null;
  }

  updateCounts() {
    const learn = C.learningCards(this.ids, C.endOfToday()).length;
    const cur = this.cur?.from;
    const mk = (n, cls, k) => h('span', { class: cls + (cur === k ? ' current' : '') }, n);
    clear(this.countsEl);
    if (col.settings.showCounts) this.countsEl.append(mk(this.newQ.length, 'c-new', 'new'), ' + ', mk(learn, 'c-learn', 'learn'), ' + ', mk(this.revQ.length, 'c-rev', 'rev'));
  }

  // ---------- display ----------
  async nextCard() {
    this.cur = this.pick();
    this.updateCounts();
    if (!this.cur) return this.finish();
    await this.showQuestion();
    this.prefetchUpcoming();
  }

  prefetchUpcoming() {
    const ids = [...this.revQ.slice(0, 4), ...this.newQ.slice(0, 4)];
    const texts = [];
    for (const c of [...ids.map((id) => col.cards.get(id)), ...C.learningCards(this.ids, Date.now() + 3600000).slice(0, 4)]) {
      const n = c && col.notes.get(c.nid);
      if (n) texts.push(n.flds.join(' '));
    }
    prefetch(texts).catch(() => {});
  }

  renderInfo() {
    const card = this.cur.card;
    const note = col.notes.get(card.nid);
    const nt = col.notetypes.get(note?.mid);
    if (!note || !nt) return null;
    const deck = col.decks.get(card.did);
    return { note, nt, r: renderCard({ card, note, nt, deckName: deck?.name || '' }) };
  }

  async showQuestion() {
    const info = this.renderInfo();
    if (!info) {
      // broken card – skip it
      this.newQ = this.newQ.filter((id) => id !== this.cur.card.id);
      this.revQ = this.revQ.filter((id) => id !== this.cur.card.id);
      return this.nextCard();
    }
    this.info = info;
    this.side = 'q';
    this.start = Date.now();
    const html = info.r.q.split(TYPE_MARKER).join(typeInputHtml());
    this.sounds = await this.frame.show(html, { css: info.nt.css, ord: this.cur.card.ord, night: isNight() && col.settings.cardNight });
    this.questionSounds = this.sounds;
    if (col.settings.autoplay && this.sounds.length) playSounds(this.sounds);
    const input = this.frame.typeInput();
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.showAnswer(); }
      });
      if (col.settings.typeFocus) input.focus();
    }
    this.renderBottom();
  }

  async showAnswer() {
    if (this.side !== 'q') return;
    this.side = 'a';
    const typed = this.frame.typeInput()?.value || '';
    const r = this.info.r;
    let html = r.a;
    if (r.typeSpec) html = html.split(TYPE_MARKER).join(compareAnswer(r.expected, typed, r.typeSpec.nc));
    this.sounds = await this.frame.show(html, { css: this.info.nt.css, ord: this.cur.card.ord, night: isNight() && col.settings.cardNight });
    // play only the sounds that weren't already on the question side
    const qNames = [...(this.questionSounds || [])];
    const answerOnly = this.sounds.filter((s) => {
      const i = qNames.findIndex((q) => q.type === s.type && (q.name === s.name && q.text === s.text));
      if (i >= 0 && this.info.nt.templates.some((t) => t.afmt.includes('{{FrontSide}}'))) { qNames.splice(i, 1); return false; }
      return true;
    });
    stopAudio();
    if (col.settings.autoplay && answerOnly.length) playSounds(answerOnly);
    this.frame.scrollToAnswer();
    document.activeElement?.blur?.();
    this.renderBottom();
  }

  renderBottom() {
    clear(this.bottom);
    if (this.side === 'q') {
      this.bottom.append(h('button', { class: 'btn primary big show-answer', onclick: () => this.showAnswer() }, 'Zobrazit odpověď', h('kbd', { class: 'key-hint inline' }, 'mezerník')));
      return;
    }
    const ctx = C.schedCtx(this.cur.card);
    const row = h('div', { class: 'ease-row' });
    for (let e = 1; e <= 4; e++) {
      const label = col.settings.showIntervals ? nextIntervalLabel(this.cur.card, e, ctx) : '';
      row.append(h('button', { class: `btn ease ease${e}`, onclick: () => this.answer(e) },
        h('span', { class: 'ease-ivl' }, label), h('span', { class: 'ease-name' }, EASE_LABELS[e - 1]),
        h('kbd', { class: 'key-hint' }, '⇧' + e)));
    }
    this.bottom.append(row);
  }

  async answer(ease) {
    if (this.side !== 'a' || this.busy) return;
    this.busy = true;
    try {
      stopAudio();
      const { card, from } = this.cur;
      const res = await C.answer(card, ease, Date.now() - this.start);
      if (from === 'new') { this.newQ = this.newQ.filter((id) => id !== card.id); this.revSinceNew = 0; }
      if (from === 'rev') { this.revQ = this.revQ.filter((id) => id !== card.id); this.revSinceNew++; }
      this.undoStack.push({ res, from, revSinceNew: this.revSinceNew });
      if (this.undoStack.length > 50) this.undoStack.shift();
      if (res.leech) toast(res.suspended ? 'Karta je pijavice a byla pozastavena.' : 'Karta je pijavice (štítek „leech“).', 3500);
      this.lastCardId = card.id;
      await this.nextCard();
    } finally {
      this.busy = false;
    }
  }

  async undo() {
    const u = this.undoStack.pop();
    if (!u) { toast('Není co vrátit.'); return; }
    await C.undoAnswer(u.res);
    const id = u.res.before.id;
    if (u.from === 'new') this.newQ.unshift(id);
    if (u.from === 'rev') this.revQ.unshift(id);
    this.revSinceNew = Math.max(0, u.revSinceNew - 1);
    this.cur = { card: col.cards.get(id), from: u.from };
    this.lastCardId = null;
    this.updateCounts();
    toast('Odpověď vrácena.');
    await this.showQuestion();
  }

  finish() {
    stopAudio();
    clear(this.bottom);
    const learnLater = C.learningCards(this.ids, C.endOfToday());
    const doc = this.frame.doc;
    doc.open();
    doc.write(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
      body{font-family:-apple-system,system-ui,sans-serif;text-align:center;padding:60px 20px;color:${isNight() ? '#eee' : '#222'};background:${isNight() ? '#1c1c1e' : '#fff'}}
      h2{font-size:28px} p{font-size:18px;opacity:.8}</style></head><body>
      <h2>🎉 Gratulujeme!</h2><p>Pro tento balíček máte prozatím hotovo.</p>
      ${learnLater.length ? `<p>Ve frontě učení zbývá ${learnLater.length} karet – objeví se, až přijdou na řadu.</p>` : ''}
      </body></html>`);
    doc.close();
    this.bottom.append(h('button', { class: 'btn primary big', onclick: () => back() }, 'Zpět na balíčky'));
    if (learnLater.length) {
      const nextDue = Math.max(0, learnLater[0].due - Date.now());
      clearTimeout(this.waitTimer);
      this.waitTimer = setTimeout(() => { if (this.root.isConnected) this.nextCard(); }, Math.min(nextDue + 500, 2 ** 31 - 1));
    }
  }

  // ---------- actions ----------
  edit() {
    if (!this.cur) return;
    const cardId = this.cur.card.id;
    openEditor(this.cur.card.nid, {
      onSave: () => {
        this.cur.card = col.cards.get(cardId) || this.cur.card;
        if (this.side === 'q' || this.side === 'a') {
          const side = this.side;
          this.showQuestion().then(() => { if (side === 'a') this.showAnswer(); });
        }
      },
      onDelete: () => this.nextCard(),
    });
  }

  async setFlag(n) {
    const c = this.cur.card;
    c.flags = c.flags === n ? 0 : n;
    await C.saveCards([c]);
    toast(c.flags ? 'Příznak nastaven.' : 'Příznak odebrán.');
  }

  async bury(note) {
    const t = C.today();
    const cards = note ? [...col.cards.values()].filter((c) => c.nid === this.cur.card.nid) : [this.cur.card];
    for (const c of cards) c.bury = t;
    await C.saveCards(cards);
    toast(note ? 'Poznámka odložena na zítra.' : 'Karta odložena na zítra.');
    this.nextCard();
  }

  async suspend(note) {
    const cards = note ? [...col.cards.values()].filter((c) => c.nid === this.cur.card.nid) : [this.cur.card];
    for (const c of cards) c.susp = true;
    await C.saveCards(cards);
    toast(note ? 'Poznámka pozastavena.' : 'Karta pozastavena.');
    this.nextCard();
  }

  more() {
    if (!this.cur) return;
    const c = this.cur.card;
    const flagNames = ['', 'červený', 'oranžový', 'zelený', 'modrý', 'růžový', 'tyrkysový', 'fialový'];
    actionSheet('Karta', [
      { label: 'Přehrát zvuk znovu (R)', action: () => this.sounds && playSounds(this.sounds) },
      ...[1, 2, 3, 4].map((n) => ({ label: `${c.flags === n ? '✓ ' : ''}Příznak: ${flagNames[n]} (Ctrl+${n})`, action: () => this.setFlag(n) })),
      { label: 'Odložit kartu (−)', action: () => this.bury(false) },
      { label: 'Odložit poznámku (=)', action: () => this.bury(true) },
      { label: 'Pozastavit kartu (@)', action: () => this.suspend(false) },
      { label: 'Pozastavit poznámku (!)', action: () => this.suspend(true) },
      { label: 'Informace o kartě (I)', action: () => this.cardInfo() },
      {
        label: 'Smazat poznámku', danger: true, action: async () => {
          if (await confirmDialog('Opravdu smazat tuto poznámku a všechny její karty?', { ok: 'Smazat', danger: true })) {
            await C.deleteNotes([c.nid]);
            this.nextCard();
          }
        },
      },
    ]);
  }

  cardInfo() {
    import('./browse.js').then((m) => m.showCardInfo(this.cur.card.id));
  }

  onKey(e, fromFrame) {
    if (!this.root.isConnected) return;
    if (document.querySelector('.modal-back')) return;
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (typing) return;
    const k = e.key;
    const digit = digitOf(e);
    const cd = codeDigit(e) || digit;
    if (e.ctrlKey && cd >= 1 && cd <= 7) { e.preventDefault(); this.setFlag(cd); return; }
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (k === ' ' || k === 'Enter') {
      e.preventDefault();
      if (this.side === 'q') this.showAnswer(); else if (this.side === 'a') this.answer(3);
    } else if (digit >= 1 && digit <= 4 && this.side === 'a') { e.preventDefault(); this.answer(digit); }
    else if (k === 'r' || k === 'R' || k === 'F5') { e.preventDefault(); this.sounds && playSounds(this.sounds); }
    else if (k === 'z' || k === 'Z') this.undo();
    else if (k === 'e' || k === 'E') { e.preventDefault(); this.edit(); }
    else if (k === '-') this.bury(false);
    else if (k === '=') this.bury(true);
    else if (k === '@') this.suspend(false);
    else if (k === '!') this.suspend(true);
    else if (k === 'i' || k === 'I') this.cardInfo();
    else if (k === 'Escape') back();
  }
}
