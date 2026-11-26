// Anki card template rendering: fields, conditionals, filters, cloze, type-in answers.

const FIELD_EMPTY = /^(?:[\s ]|&nbsp;|<\/?(?:br|div)\s?\/?>)*$/i;
export const isFieldEmpty = (s) => FIELD_EMPTY.test(s || '');
export const TYPE_MARKER = '\u0001TYPEANS\u0001';

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let decoder;
export function decodeEntities(s) {
  if (!s.includes('&')) return s;
  decoder ||= document.createElement('textarea');
  decoder.innerHTML = s;
  return decoder.value;
}

export function stripHtml(s) {
  s = String(s || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/?div[^>]*>|<\/?p[^>]*>|<\/li>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

export function stripMedia(s) {
  return String(s || '').replace(/\[sound:[^\]]*\]/g, '');
}

// ---------- template parsing ----------
const parseCache = new Map();

function parseTemplate(src) {
  if (parseCache.has(src)) return parseCache.get(src);
  const root = { children: [] };
  const stack = [root];
  const re = /\{\{([\s\S]*?)\}\}/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.children.push({ t: 'text', v: src.slice(last, m.index) });
    last = re.lastIndex;
    const inner = m[1].trim();
    if (inner.startsWith('#') || inner.startsWith('^')) {
      const node = { t: 'cond', neg: inner[0] === '^', key: inner.slice(1).trim(), children: [] };
      top.children.push(node);
      stack.push(node);
    } else if (inner.startsWith('/')) {
      const key = inner.slice(1).trim();
      // pop until matching
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].key === key) { stack.length = i; break; }
      }
    } else if (inner.startsWith('!')) {
      // comment
    } else {
      const parts = inner.split(':');
      const field = parts.pop().trim();
      top.children.push({ t: 'rep', field, filters: parts.map((p) => p.trim()) });
    }
  }
  if (last < src.length) stack[stack.length - 1].children.push({ t: 'text', v: src.slice(last) });
  parseCache.set(src, root.children);
  if (parseCache.size > 500) parseCache.delete(parseCache.keys().next().value);
  return root.children;
}

function lookup(ctx, name) {
  if (name in ctx.fields) return ctx.fields[name];
  const lower = name.toLowerCase();
  for (const k of Object.keys(ctx.fields)) if (k.toLowerCase() === lower) return ctx.fields[k];
  return undefined;
}

function renderNodes(nodes, ctx) {
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'cond') {
      let key = n.key;
      let val;
      const cz = /^cloze:/i.test(key);
      if (cz) key = key.slice(6);
      val = lookup(ctx, key);
      let nonEmpty = val !== undefined && !isFieldEmpty(val);
      if (cz && val !== undefined) nonEmpty = clozeNumbers(val).has(ctx.ord + 1);
      if (nonEmpty !== n.neg) out += renderNodes(n.children, ctx);
    } else {
      out += renderReplacement(n, ctx);
    }
  }
  return out;
}

let hintCounter = 0;

function renderReplacement(n, ctx) {
  const { field, filters } = n;
  if (filters[0] === 'type') {
    if (!ctx.typeSpec) {
      const rest = filters.slice(1);
      ctx.typeSpec = { field, cloze: rest.includes('cloze'), nc: rest.includes('nc') };
    }
    return TYPE_MARKER;
  }
  let text = lookup(ctx, field);
  if (text === undefined) {
    if (filters.length === 0) return `<span class="ankipad-missing">{{${escapeHtml(field)}}}</span>`;
    text = '';
  }
  for (let i = filters.length - 1; i >= 0; i--) {
    const f = filters[i];
    const fl = f.toLowerCase();
    if (fl === 'text') text = stripHtml(text);
    else if (fl === 'cloze') text = renderCloze(text, ctx.ord + 1, ctx.side === 'q');
    else if (fl === 'cloze-only') text = clozeOnly(text, ctx.ord + 1);
    else if (fl === 'hint') {
      if (isFieldEmpty(text)) { text = ''; continue; }
      const id = 'hint' + (++hintCounter);
      text = `<a class="hint" href="#" onclick="this.style.display='none';document.getElementById('${id}').style.display='block';return false;">${escapeHtml(field)}</a><div id="${id}" class="hint" style="display:none">${text}</div>`;
    } else if (fl === 'furigana') text = text.replace(/ ?([^ >]+?)\[(.+?)\]/g, '<ruby><rb>$1</rb><rt>$2</rt></ruby>');
    else if (fl === 'kanji') text = text.replace(/ ?([^ >]+?)\[(.+?)\]/g, '$1');
    else if (fl === 'kana') text = text.replace(/ ?([^ >]+?)\[(.+?)\]/g, '$2');
    else if (fl.startsWith('tts')) {
      const lang = (f.split(/\s+/)[1] || '').replace('_', '-');
      text = `[anki:tts lang=${lang}]${stripHtml(text)}[/anki:tts]`;
    }
  }
  return text;
}

// ---------- cloze ----------
// Parses text into nodes: strings and {ord:Set, content:[nodes], hint}
function parseCloze(text) {
  const root = { content: [] };
  const stack = [root];
  const re = /\{\{c(\d+)::|\}\}/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[0] === '}}') {
      if (stack.length === 1) continue; // stray
      top.content.push(text.slice(last, m.index));
      last = re.lastIndex;
      stack.pop();
      // split hint at last top-level "::" within string parts
      const c = top.content;
      for (let i = c.length - 1; i >= 0; i--) {
        if (typeof c[i] === 'string') {
          const idx = c[i].lastIndexOf('::');
          if (idx >= 0) {
            top.hint = [c[i].slice(idx + 2), ...c.slice(i + 1).map(flattenCloze)].join('');
            c.splice(i, c.length - i, c[i].slice(0, idx));
            break;
          }
        }
      }
    } else {
      top.content.push(text.slice(last, m.index));
      last = re.lastIndex;
      const node = { ord: Number(m[1]), content: [] };
      top.content.push(node);
      stack.push(node);
    }
  }
  // unclosed clozes -> treat as text
  while (stack.length > 1) {
    const node = stack.pop();
    const parent = stack[stack.length - 1];
    parent.content.pop();
    parent.content.push(`{{c${node.ord}::`, ...node.content);
  }
  root.content.push(text.slice(last));
  return root.content;
}

function flattenCloze(n) {
  if (typeof n === 'string') return n;
  return n.content.map(flattenCloze).join('');
}

export function clozeNumbers(text) {
  const set = new Set();
  const re = /\{\{c(\d+)::/g;
  let m;
  while ((m = re.exec(text || ''))) set.add(Number(m[1]));
  return set;
}

function renderClozeNodes(nodes, ord, question) {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') { out += n; continue; }
    const inner = renderClozeNodes(n.content, ord, question);
    if (n.ord === ord) {
      if (question) {
        const hint = n.hint ? escapeHtml(stripHtml(n.hint)) : '...';
        out += `<span class="cloze" data-cloze="${escapeHtml(flattenCloze(n))}" data-ordinal="${n.ord}">[${hint}]</span>`;
      } else {
        out += `<span class="cloze" data-ordinal="${n.ord}">${inner}</span>`;
      }
    } else {
      out += `<span class="cloze-inactive" data-ordinal="${n.ord}">${inner}</span>`;
    }
  }
  return out;
}

export function renderCloze(text, ord, question) {
  if (!clozeNumbers(text).has(ord)) return '';
  return renderClozeNodes(parseCloze(text), ord, question);
}

function collectActive(nodes, ord, out) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.ord === ord) out.push(flattenCloze(n));
    else collectActive(n.content, ord, out);
  }
  return out;
}

export function clozeOnly(text, ord) {
  return collectActive(parseCloze(text), ord, []).join(', ');
}

// ---------- card rendering ----------
export function buildFields(note, nt) {
  const fields = {};
  nt.fields.forEach((name, i) => { fields[name] = note.flds[i] ?? ''; });
  return fields;
}

// Returns { q, a, typeSpec, expected } — q/a contain TYPE_MARKER where {{type:}} was.
export function renderCard({ card, note, nt, deckName }) {
  const tmpl = nt.kind === 1 ? nt.templates[0] : nt.templates[card.ord] || nt.templates[0];
  const fields = buildFields(note, nt);
  Object.assign(fields, {
    Tags: note.tags.join(' '),
    Type: nt.name,
    Deck: deckName,
    Subdeck: deckName.split('::').pop(),
    Card: tmpl ? tmpl.name : '',
    CardFlag: card.flags ? 'flag' + card.flags : '',
    CardID: String(card.id),
  });
  const ctxQ = { fields, ord: card.ord, side: 'q', typeSpec: null };
  let q = renderNodes(parseTemplate(tmpl?.qfmt || ''), ctxQ).trim();
  const ctxA = { fields: { ...fields, FrontSide: q }, ord: card.ord, side: 'a', typeSpec: null };
  let a = renderNodes(parseTemplate(tmpl?.afmt || ''), ctxA).trim();
  const typeSpec = ctxQ.typeSpec;
  let expected = '';
  if (typeSpec) {
    const raw = lookup(ctxQ, typeSpec.field) ?? '';
    expected = typeSpec.cloze ? clozeOnly(raw, card.ord + 1) : raw;
    expected = stripHtml(stripMedia(expected));
  }
  if (!typeSpec) {
    a = a.split(TYPE_MARKER).join('');
  } else {
    // Like Anki: the comparison also replaces a {{type:}} that came in via {{FrontSide}},
    // and <hr id=answer> is moved so it sits right above the comparison. Show it only once.
    const parts = a.split(TYPE_MARKER);
    if (parts.length > 1) {
      const hrRe = /<hr[^>]*\bid\s*=\s*["']?answer["']?[^>]*>/gi;
      const hadHr = hrRe.test(a);
      let after = parts.pop();
      let before = parts.join('');
      if (hadHr) { before = before.replace(hrRe, ''); after = after.replace(hrRe, ''); }
      a = before + (hadHr ? '<hr id=answer>' : '') + TYPE_MARKER + after;
    }
  }
  return { q, a, typeSpec, expected, hasTypeOnAnswer: !!ctxA.typeSpec };
}

export function isQuestionEmpty(note, nt, ord) {
  if (nt.kind === 1) {
    const tmpl = nt.templates[0];
    const used = [...tmpl.qfmt.matchAll(/\{\{[^}]*cloze:([^}]+)\}\}/g)].map((m) => m[1].trim());
    const fields = buildFields(note, nt);
    return !used.some((f) => clozeNumbers(fields[f] || '').has(ord + 1));
  }
  const tmpl = nt.templates[ord];
  if (!tmpl) return true;
  const fields = buildFields(note, nt);
  const empty = Object.fromEntries(Object.keys(fields).map((k) => [k, '']));
  const r1 = renderNodes(parseTemplate(tmpl.qfmt), { fields, ord, side: 'q' });
  const r2 = renderNodes(parseTemplate(tmpl.qfmt), { fields: empty, ord, side: 'q' });
  return r1 === r2;
}

// Which card ordinals should exist for a note.
export function cardOrdsFor(note, nt) {
  if (nt.kind === 1) {
    const used = [...nt.templates[0].qfmt.matchAll(/\{\{[^}]*cloze:([^}]+)\}\}/g)].map((m) => m[1].trim());
    const fields = buildFields(note, nt);
    const nums = new Set();
    for (const f of used) for (const n of clozeNumbers(fields[f] || '')) nums.add(n);
    return [...nums].sort((a, b) => a - b).map((n) => n - 1);
  }
  return nt.templates.map((t, i) => i).filter((i) => !isQuestionEmpty(note, nt, i));
}

// ---------- type answer comparison ----------
function stripCombining(s) {
  return s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
}

function diff(a, b) {
  // LCS over code points; returns arrays of [char, matched] for a and b
  const A = Array.from(a), B = Array.from(b);
  const n = A.length, m = B.length;
  if (n * m > 4e6) return { a: A.map((c) => [c, false]), b: B.map((c) => [c, false]) };
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ra = [], rb = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ra.push([A[i], true]); rb.push([B[j], true]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ra.push([A[i], false]); i++; }
    else { rb.push([B[j], false]); j++; }
  }
  while (i < n) ra.push([A[i++], false]);
  while (j < m) rb.push([B[j++], false]);
  return { a: ra, b: rb };
}

function spans(list, goodCls, badCls) {
  let out = '', cur = null, buf = '';
  const flush = () => { if (buf) out += `<span class="${cur ? goodCls : badCls}">${escapeHtml(buf)}</span>`; buf = ''; };
  for (const [ch, ok] of list) {
    if (ok !== cur) { flush(); cur = ok; }
    buf += ch;
  }
  flush();
  return out;
}

export function compareAnswer(expected, provided, nc = false) {
  let exp = expected.normalize('NFC').trim();
  let prov = (provided || '').normalize('NFC').trim();
  if (nc) { exp = stripCombining(exp); prov = stripCombining(prov); }
  if (!prov) return `<code id="typeans">${escapeHtml(exp)}</code>`;
  if (prov === exp) return `<code id="typeans"><span class="typeGood">${escapeHtml(exp)}</span></code>`;
  const d = diff(prov, exp);
  return `<code id="typeans">${spans(d.a, 'typeGood', 'typeBad')}<br><span id="typearrow">&darr;</span><br>${spans(d.b, 'typeGood', 'typeMissed')}</code>`;
}

export function typeInputHtml() {
  return '<center><input type="text" id="typeans" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done"></center>';
}
