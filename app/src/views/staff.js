// Staff and the roster. A new or reset PIN is shown once; nobody can read one back.
import { h, ask, tell } from '../core/dom.js';
import { ROLES } from '../shared/perms.js';
import { btn, card, hours, chip, timeOf } from './ui.js';

let day = null;

export async function staffView(ctx) {
  const { S, call } = ctx;
  day ||= S.today;
  const r = await call('GET /api/roster', { day });
  if (!r) return [];
  const showPin = (name, pin) => tell(`${name}'s PIN`, h('div', h('p.bigpin', pin), h('p.muted', 'Shown once. Hand it over in person.',
    ctx.till.mode === 'browser' ? ' It works on this device only: PINs never leave the device they were set on.' : '')));
  const edit = async (p = {}) => {
    const v = await ask({ title: p.id ? p.name : 'New member of staff', ok: 'Save', fields: [
      { name: 'name', label: 'Name', value: p.name || '', required: true },
      { name: 'role', label: 'Role', type: 'select', value: p.role || 'waiter', options: ROLES },
      p.id ? { name: 'active', label: 'Can sign in', type: 'checkbox', value: p.active !== false } : null,
      p.id ? { name: 'reset', label: 'Give them a new PIN', type: 'checkbox', value: !p.hasPin } : null,
    ].filter(Boolean) });
    if (!v) return;
    const res = await call('POST /api/staff', { person: { id: p.id, name: v.name, role: v.role, active: p.id ? v.active : true }, resetPin: !!v.reset });
    if (!res) return;
    if (res.pin) await showPin(v.name, res.pin);
    ctx.paint();
  };
  return [
    h('div.head', h('h1', 'Staff'), btn('Add someone', () => edit(), 'primary')),
    card(h('div.row.between', h('h2', 'Roster'), h('input', { type: 'date', value: day, max: S.today, 'aria-label': 'Day', onchange: e => { day = e.target.value || S.today; ctx.paint(); } })),
      h('div.table-wrap', h('table.data', h('thead', h('tr', ['Name', 'Role', 'Spells', 'Hours', ''].map(x => h('th', x)))),
        h('tbody', r.staff.map(p => h('tr' + (p.active ? '' : '.muted'),
          h('td', p.name, p.hasPin ? null : chip('no PIN here', 'gold')), h('td', p.role),
          h('td', p.spells.map(sp => `${timeOf(sp.in)}–${sp.out ? timeOf(sp.out) : 'now'}`).join(', ') || '—'),
          h('td.num', p.ms ? hours(p.ms) : '—'), h('td', btn('Edit', () => edit(p), 'ghost small')))))))),
    h('p.muted.small', 'Managers and the owner approve with their PIN alone, so no two of them may share one. Hours come from the clock-in and clock-out times; a spell still open counts up to now.'),
  ];
}
