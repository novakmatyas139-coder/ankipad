// Turns rendered card HTML into a document inside an iframe: media, sounds, TTS, MathJax-style math.
import * as db from './db.js';
import { escapeHtml } from './template.js';

let mediaNames = new Set();
const urlCache = new Map(); // name -> object URL
const MAX_CACHE = 400;

export async function loadMediaNames() {
  mediaNames = new Set((await db.getAllKeys('media')).map((n) => n.normalize('NFC')));
}
export const hasMedia = (n) => mediaNames.has(n);
export function addMediaName(n) { mediaNames.add(n.normalize('NFC')); }

function resolveName(raw) {
  let n = raw;
  try { n = decodeURIComponent(raw); } catch { /* keep */ }
  n = n.replace(/&amp;/g, '&').normalize('NFC');
  if (mediaNames.has(n)) return n;
  const r = raw.normalize('NFC');
  if (mediaNames.has(r)) return r;
  return null;
}

const SRC_RE = /(\b(?:src|poster|data-src)\s*=\s*)(["'])(.*?)\2|(\b(?:src|poster)\s*=\s*)([^\s"'>]+)/gi;
const CSS_URL_RE = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;

function collectRefs(text, out) {
  let m;
  SRC_RE.lastIndex = 0;
  while ((m = SRC_RE.exec(text))) {
    const n = resolveName(m[3] ?? m[5]);
    if (n) out.add(n);
  }
  CSS_URL_RE.lastIndex = 0;
  while ((m = CSS_URL_RE.exec(text))) {
    const n = resolveName(m[2]);
    if (n) out.add(n);
  }
  const sr = /\[sound:(.+?)\]/g;
  while ((m = sr.exec(text))) {
    const n = resolveName(m[1]);
    if (n) out.add(n);
  }
  return out;
}

export async function ensureMedia(names) {
  const missing = [...names].filter((n) => !urlCache.has(n));
  for (const n of missing) {
    const rec = await db.get('media', n);
    if (rec) urlCache.set(n, URL.createObjectURL(rec.blob));
  }
  // simple LRU-ish trimming
  if (urlCache.size > MAX_CACHE) {
    for (const [k, v] of urlCache) {
      if (urlCache.size <= MAX_CACHE * 0.75) break;
      if (names.has(k)) continue;
      URL.revokeObjectURL(v);
      urlCache.delete(k);
    }
  }
}

export function refsCached(text) {
  for (const n of collectRefs(text, new Set())) if (!urlCache.has(n)) return false;
  return true;
}

export async function prefetch(texts) {
  const names = new Set();
  for (const t of texts) collectRefs(t, names);
  await ensureMedia(names);
}

export const mediaUrl = (name) => urlCache.get(name);

function rewrite(text) {
  text = text.replace(SRC_RE, (all, a1, q, v1, a2, v2) => {
    const n = resolveName(v1 ?? v2);
    if (!n || !urlCache.has(n)) return all;
    return `${a1 ?? a2}"${urlCache.get(n)}"`;
  });
  return text;
}
function rewriteCss(css) {
  return css.replace(CSS_URL_RE, (all, q, v) => {
    const n = resolveName(v);
    return n && urlCache.has(n) ? `url("${urlCache.get(n)}")` : all;
  });
}

const PLAY_SVG = '<svg viewBox="0 0 64 64" width="40" height="40"><circle cx="32" cy="32" r="29" fill="#fff" stroke="#888" stroke-width="3"/><path d="M24 18 L46 32 L24 46 z" fill="#333"/></svg>';

// Returns { html, sounds: [{type:'file',name}|{type:'tts',lang,text}] }
function processAv(html) {
  const sounds = [];
  html = html.replace(/\[sound:(.+?)\]/g, (all, name) => {
    const n = resolveName(name) || name;
    const idx = sounds.push({ type: 'file', name: n }) - 1;
    return `<a class="replay-button soundLink" href="#" data-av="${idx}" aria-label="Přehrát">${PLAY_SVG}</a>`;
  });
  html = html.replace(/\[anki:tts lang=([^\]]*)\]([\s\S]*?)\[\/anki:tts\]/g, (all, lang, text) => {
    const idx = sounds.push({ type: 'tts', lang, text }) - 1;
    return `<a class="replay-button soundLink" href="#" data-av="${idx}" aria-label="Přečíst">${PLAY_SVG}</a>`;
  });
  return { html, sounds };
}

function processLatex(html) {
  return html
    .replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, (a, t) => `\\[${t}\\]`)
    .replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, (a, t) => `\\(${t}\\)`)
    .replace(/\[latex\]([\s\S]*?)\[\/latex\]/g, (a, t) => {
      const s = t.replace(/<br\s*\/?>/gi, ' ').trim();
      const inner = s.replace(/^\$\$?([\s\S]*?)\$\$?$/, '$1');
      return `\\[${inner}\\]`;
    });
}

const BASE_CSS = `
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 20px 16px 40px; overflow-wrap: break-word; }
body.card { min-height: 100vh; box-sizing: border-box; }
img { max-width: 100%; height: auto; }
video { max-width: 100%; }
#typeans { width: 100%; box-sizing: border-box; line-height: 1.75; }
input#typeans { font-size: 1.1em; padding: 6px 10px; border: 1px solid #999; border-radius: 6px; background: #fff; color: #000; }
code#typeans { font-family: Menlo, Courier, monospace; white-space: pre-wrap; display: inline-block; text-align: left; width: auto; max-width: 100%; }
.typeGood { background: #afa; color: black; }
.typeBad { background: #faa; color: black; }
.typeMissed { background: #ccc; color: black; }
.replay-button { display: inline-block; vertical-align: middle; margin: 4px; text-decoration: none; }
.replay-button svg { width: 40px; height: 40px; }
.nightMode .replay-button svg circle { fill: #333; stroke: #aaa; } .nightMode .replay-button svg path { fill: #eee; }
.cloze { font-weight: bold; color: blue; }
.nightMode .cloze { color: lightblue; }
.ankipad-missing { color: #c00; font-family: monospace; }
.nightMode.card { background-color: #1e1e1e; color: #e6e6e6; }
a.hint { color: #2a6fd6; }
`;

export class CardFrame {
  constructor(container, { onKey, onAvClick }) {
    this.container = container;
    this.onKey = onKey;
    this.onAvClick = onAvClick;
    this.iframe = document.createElement('iframe');
    this.iframe.className = 'card-frame';
    this.iframe.setAttribute('title', 'Karta');
    container.append(this.iframe);
  }

  get doc() { return this.iframe.contentDocument; }

  // Synchronous write when media are cached; async otherwise.
  async show(html, { css = '', ord = 0, night = false }) {
    const prepared = processLatex(html);
    if (!refsCached(prepared + css)) await prefetch([prepared, css]);
    return this.write(prepared, css, ord, night);
  }

  write(html, css, ord, night) {
    const { html: body, sounds } = processAv(html);
    const docHtml = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="lib/katex/katex.min.css">
<style>${BASE_CSS}</style><style>${rewriteCss(css)}</style></head>
<body class="card card${ord + 1}${night ? ' nightMode night_mode' : ''}"><div id="qa">${rewrite(body)}</div></body></html>`;
    const doc = this.doc;
    doc.open();
    doc.write(docHtml);
    doc.close();
    this.attach(doc);
    this.renderMath(doc);
    return sounds;
  }

  attach(doc) {
    doc.addEventListener('keydown', (e) => this.onKey(e, true));
    doc.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('[data-av]');
      if (a) { e.preventDefault(); this.onAvClick(Number(a.dataset.av)); }
    });
  }

  renderMath(doc) {
    const text = doc.body.textContent;
    if (!/\\\(|\\\[/.test(text) || !window.renderMathInElement) return;
    try {
      window.renderMathInElement(doc.body, {
        delimiters: [{ left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }],
        throwOnError: false,
      });
    } catch (e) { console.warn(e); }
  }

  typeInput() { return this.doc?.getElementById('typeans'); }
  scrollToAnswer() {
    const hr = this.doc?.getElementById('answer');
    if (hr && hr.getBoundingClientRect().top > this.iframe.clientHeight * 0.5) hr.scrollIntoView({ block: 'start' });
  }
}

// ---------- audio ----------
const audio = new Audio();
let queue = [];
audio.addEventListener('ended', () => playNext());
function playNext() {
  const item = queue.shift();
  if (!item) return;
  if (item.type === 'tts') {
    if (!('speechSynthesis' in window)) return playNext();
    const u = new SpeechSynthesisUtterance(item.text);
    if (item.lang) u.lang = item.lang;
    u.onend = () => playNext();
    speechSynthesis.speak(u);
    return;
  }
  const url = urlCache.get(item.name);
  if (!url) return playNext();
  audio.src = url;
  audio.play().catch(() => playNext());
}
export function playSounds(list) {
  stopAudio();
  queue = [...list];
  playNext();
}
export function stopAudio() {
  queue = [];
  audio.pause();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
export function sanitizeName(n) { return escapeHtml(n); }
