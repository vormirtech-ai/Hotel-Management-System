// DOM helpers: build elements, show a toast, ask a question in a dialog.
// Invariant: nothing here knows about the till or storage.

export function h(tag, attrs, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v === true ? true : v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}

export function toast(msg, kind = 'info', ms = 4500) {
  const box = document.getElementById('toasts');
  const t = h('div.toast.' + kind, { role: kind === 'error' ? 'alert' : 'status' }, msg);
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

// When a refusal points at something on screen, scroll to it and make it flash.
export function highlight(focus) {
  const el = focus && document.querySelector(`[data-focus~="${focus}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// A modal form. fields: [{ name, label, type, value, options, required, inputmode }]
// Resolves with the values, or null when cancelled.
export function ask({ title, text, fields = [], ok = 'OK', danger = false }) {
  return new Promise(resolve => {
    const dlg = h('dialog.dlg');
    const inputs = fields.map(f => {
      const id = 'f-' + f.name;
      const input = f.type === 'select'
        ? h('select', { id, name: f.name }, f.options.map(o => h('option', { value: o.value ?? o, selected: (o.value ?? o) === f.value }, o.label ?? o)))
        : f.type === 'textarea' ? h('textarea', { id, name: f.name, rows: 6, value: f.value ?? '', readOnly: !!f.readOnly })
        : f.type === 'checkbox' ? h('input', { id, name: f.name, type: 'checkbox', checked: !!f.value })
        : h('input', { id, name: f.name, type: f.type || 'text', value: f.value ?? '', required: !!f.required, inputMode: f.inputmode,
                        autocomplete: f.type === 'password' ? 'off' : undefined, placeholder: f.placeholder || '' });
      return { f, input, row: h('label.field' + (f.type === 'checkbox' ? '.check' : ''), { for: id }, h('span', f.label), input) };
    });
    const close = v => { dlg.close(); dlg.remove(); resolve(v); };
    const form = h('form', { method: 'dialog', onsubmit: e => {
      e.preventDefault();
      for (const { f, input } of inputs) if (f.required && !String(input.value).trim()) { input.focus(); input.classList.add('bad'); return; }
      close(Object.fromEntries(inputs.map(({ f, input }) => [f.name, f.type === 'checkbox' ? input.checked : input.value])));
    } },
      h('h2', title), text ? h('p.muted', text) : null, inputs.map(i => i.row),
      h('div.row.end', h('button.ghost', { type: 'button', onclick: () => close(null) }, 'Cancel'),
                       h('button' + (danger ? '.danger' : '.primary'), { type: 'submit' }, ok)));
    dlg.addEventListener('cancel', e => { e.preventDefault(); close(null); });
    dlg.append(form); document.body.append(dlg); dlg.showModal();
    (inputs.find(i => !i.f.readOnly)?.input || form.querySelector('button.primary,button.danger'))?.focus();
  });
}

export const confirmBox = (title, text, ok = 'Yes', danger = false) => ask({ title, text, ok, danger }).then(v => v !== null);

// Show something once, with one button. Used for PINs that cannot be read back.
export function tell(title, body, ok = 'Done') {
  return new Promise(resolve => {
    const dlg = h('dialog.dlg', h('h2', title), body, h('div.row.end', h('button.primary', { onclick: () => { dlg.close(); dlg.remove(); resolve(); } }, ok)));
    dlg.addEventListener('cancel', e => e.preventDefault());
    document.body.append(dlg); dlg.showModal();
  });
}

export const isOpenDialog = () => !!document.querySelector('dialog[open]');
