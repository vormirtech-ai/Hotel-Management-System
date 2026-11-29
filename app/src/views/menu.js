// The menu: prices, half plates, options, and the 86 switch.
// A half plate is a price on the dish, never a negative modifier.
import { h, ask } from '../core/dom.js';
import { parse } from '../shared/money.js';
import { rs, btn, chip, empty } from './ui.js';

export function menu(ctx) {
  const { S, call, refresh } = ctx;
  const save = async item => { if (await call('POST /api/menu', { item })) refresh(); };
  const edit = async (m = {}) => {
    const v = await ask({ title: m.id ? m.name : 'New dish', ok: 'Save', fields: [
      { name: 'name', label: 'Name', value: m.name || '', required: true },
      { name: 'cat', label: 'Section of the carte', value: m.cat || '' },
      { name: 'course', label: 'Course', type: 'select', value: m.course || S.settings.courses[0], options: S.settings.courses },
      { name: 'station', label: 'Cooked at', type: 'select', value: m.station || S.settings.stations[0], options: S.settings.stations },
      { name: 'price', label: 'Price (₹)', value: m.pricePaise ? (m.pricePaise / 100).toFixed(2) : '', inputmode: 'decimal', required: true },
      { name: 'half', label: 'Half-plate price (₹, blank if none)', value: m.halfPricePaise ? (m.halfPricePaise / 100).toFixed(2) : '', inputmode: 'decimal' },
      { name: 'mods', label: 'Options, one per line ("Extra raita = 75")', type: 'textarea', value: (m.mods || []).map(x => x.paise ? `${x.name} = ${x.paise / 100}` : x.name).join('\n') },
      m.id ? { name: 'archived', label: 'Take off the menu for good', type: 'checkbox', value: false } : null,
    ].filter(Boolean) });
    if (!v) return;
    const mods = v.mods.split('\n').map(x => x.trim()).filter(Boolean).map(x => { const [n, p] = x.split('='); return { name: n.trim(), paise: p ? parse(p.trim()) || 0 : 0 }; });
    save({ ...m, name: v.name, cat: v.cat || v.course, course: v.course, station: v.station, pricePaise: parse(v.price),
           halfPricePaise: v.half.trim() ? parse(v.half) : null, mods, archived: !!v.archived });
  };
  const cats = [...new Set(S.menu.map(m => m.cat))];
  return [
    h('div.head', h('h1', 'Menu'), btn('New dish', () => edit(), 'primary')),
    S.menu.length ? cats.map(c => h('section.card', h('h2', c), h('ul.menu-list', S.menu.filter(m => m.cat === c).map(m => h('li',
      h('button.lname', { onclick: () => edit(m) }, h('span', m.name), h('small', `${rs(m.pricePaise)}${m.halfPricePaise ? ' · half ' + rs(m.halfPricePaise) : ''} · ${m.station} · ${m.course}`)),
      m.out ? chip("86'd", 'red') : null,
      btn(m.out ? 'Back on' : '86', () => save({ ...m, out: !m.out }), m.out ? 'small' : 'ghost small', { 'aria-label': m.out ? `Put ${m.name} back on` : `86 ${m.name}` })))))) : empty('No dishes yet.'),
  ];
}
