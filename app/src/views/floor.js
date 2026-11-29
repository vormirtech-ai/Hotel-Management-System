// The floor: every table at a glance. Tap a free table to seat it, a seated
// one to ring dishes.
import { h, ask } from '../core/dom.js';
import { rs, mins, active, chip, card, timeOf } from './ui.js';

export async function seat({ S, call, go }, table) {
  const today = S.bookings.filter(b => b.status === 'BOOKED' && Math.abs(b.at - S.now) < 3 * 3600000);
  const v = await ask({ title: `Seat table ${table}`, ok: 'Seat', fields: [
    { name: 'covers', label: 'Covers', type: 'number', value: '2', inputmode: 'numeric', required: true },
    today.length ? { name: 'bookingId', label: 'Booking', type: 'select', value: '', options: [{ value: '', label: 'Walk-in' },
      ...today.map(b => ({ value: b.id, label: `${timeOf(b.at)} ${b.name} (${b.covers})` }))] } : null,
  ].filter(Boolean) });
  if (!v) return;
  const r = await call('POST /api/open', { table, covers: Number(v.covers) || 1, bookingId: v.bookingId || null });
  if (r) go('#/order/' + r.orderId);
}

export function floor(ctx) {
  const { S } = ctx;
  const seated = Object.fromEntries(S.orders.filter(active).map(o => [o.table, o]));
  const tiles = S.settings.tables.map(t => {
    const o = seated[t];
    if (!o) return h('button.table.free', { 'data-table': t, onclick: () => seat(ctx, t) }, h('b', t), h('small', 'free'));
    const held = o.lines.filter(l => l.state === 'HELD').length;
    const cooking = o.kots.filter(k => k.state !== 'SERVED').length;
    return h('a.table.' + o.status.toLowerCase(), { href: (o.status === 'BILLED' ? '#/bill/' : '#/order/') + o.id, 'data-table': t },
      h('b', t), h('small', `${o.covers} covers · ${mins(o.openedAt, S.now)}m`),
      h('span.amt', rs(o.status === 'BILLED' ? o.cost.due : o.cost.total)),
      h('span.flags', held ? chip(`${held} held`, 'gold') : null, cooking ? chip(`${cooking} cooking`, 'blue') : null,
        o.status === 'BILLED' ? chip('billed', 'gold') : null));
  });
  const upcoming = S.bookings.filter(b => b.status === 'BOOKED' && b.at > S.now - 3600000).sort((a, b) => a.at - b.at).slice(0, 6);
  return [
    h('div.head', h('h1', 'Floor'), h('span.muted', `${Object.keys(seated).length} of ${S.settings.tables.length} seated`)),
    h('div.grid.tables', tiles),
    upcoming.length ? card(h('h2', 'Coming in'), h('ul.list', upcoming.map(b => h('li', h('b', timeOf(b.at)), ` ${b.name} · ${b.covers}`, b.table ? ` · table ${b.table}` : '', b.note ? h('small.muted', ' — ' + b.note) : '')))) : null,
    h('p.muted.small', 'Tap a free table to seat it.'),
  ];
}
