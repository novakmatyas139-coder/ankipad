// Small DOM helpers, modals and toasts.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  if (value !== undefined) el.value = value;
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

let toastTimer;
export function toast(msg, ms = 2500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

export function modal(content, { onClose, wide } = {}) {
  const root = document.getElementById('modal-root');
  const box = h('div', { class: 'modal' + (wide ? ' wide' : '') }, content);
  const back = h('div', { class: 'modal-back' }, box);
  const close = () => { back.remove(); document.removeEventListener('keydown', esc, true); onClose && onClose(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', esc, true);
  root.append(back);
  return { close, box };
}

export function confirmDialog(text, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const m = modal([
      h('p', { class: 'modal-text' }, text),
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', onclick: () => m.close() }, 'Zrušit'),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { result = true; m.close(); } }, ok)),
    ], { onClose: () => resolve(result) });
  });
}

export function promptDialog(text, def = '', { ok = 'OK', type = 'text' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { class: 'input', type, value: def });
    const submit = () => { result = input.value; m.close(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const m = modal([
      h('p', { class: 'modal-text' }, text),
      input,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', onclick: () => m.close() }, 'Zrušit'),
        h('button', { class: 'btn primary', onclick: submit }, ok)),
    ], { onClose: () => resolve(result) });
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}

// items: [{label, action, danger}]
export function actionSheet(title, items) {
  const m = modal([
    title ? h('h3', { class: 'sheet-title' }, title) : null,
    h('div', { class: 'sheet' }, items.filter(Boolean).map((it) => h('button', {
      class: 'sheet-item' + (it.danger ? ' danger' : ''),
      onclick: () => { m.close(); it.action(); },
    }, it.label))),
    h('div', { class: 'modal-buttons' }, h('button', { class: 'btn', onclick: () => m.close() }, 'Zavřít')),
  ]);
  return m;
}

export function progressDialog(text) {
  const p = h('p', { class: 'modal-text' }, text);
  const m = modal([h('div', { class: 'spinner' }), p]);
  return { set: (t) => { p.textContent = t; }, close: m.close };
}

export function fmtDate(ms) {
  return new Date(ms).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
}

export function plural(n, one, few, many) {
  if (n === 1) return `${n} ${one}`;
  if (n >= 2 && n <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}
