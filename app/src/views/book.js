// The book: reservations. Seat one straight onto a table.
import { h, ask } from '../core/dom.js';
import { empty, btn, chip, dateTimeOf } from './ui.js';
import { seat } from './floor.js';

const local = ts => { const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };

export function book(ctx) {
  const { S, call, refresh } = ctx;
  const edit = async (b = {}) => {
    const v = await ask({ title: b.id ? 'Booking' : 'New booking', ok: 'Save', fields: [
      { name: 'name', label: 'Name', value: b.name || '', required: true },
      { name: 'phone', label: 'Phone', value: b.phone || '', type: 'tel', inputmode: 'tel' },
      { name: 'covers', label: 'Covers', type: 'number', value: String(b.covers || 2), inputmode: 'numeric' },
      { name: 'at', label: 'When', type: 'datetime-local', value: local(b.at || Math.ceil(S.now / 1800000) * 1800000 + 3600000), required: true },
      { name: 'table', label: 'Table (optional)', type: 'select', value: b.table || '', options: [{ value: '', label: 'Any' }, ...S.settings.tables] },
      { name: 'note', label: 'Note', value: b.note || '', placeholder: 'anniversary, window seat…' },
      b.id ? { name: 'status', label: 'Status', type: 'select', value: b.status, options: ['BOOKED', 'CANCELLED', 'NO-SHOW'] } : null,
    ].filter(Boolean) });
    if (!v) return;
    const r = await call('POST /api/book', { booking: { ...b, ...v, covers: Number(v.covers), at: new Date(v.at).getTime() } });
    if (r) refresh();
  };
  const list = [...S.bookings].sort((a, b) => a.at - b.at);
  return [
    h('div.head', h('h1', 'Book'), btn('New booking', () => edit(), 'primary')),
    list.length ? h('ul.cards', list.map(b => h('li.card.booking' + (b.status !== 'BOOKED' ? '.done' : ''),
      h('div', h('b', dateTimeOf(b.at)), ` · ${b.name} · ${b.covers} covers`, b.table ? ` · table ${b.table}` : ''),
      h('small.muted', [b.phone, b.note].filter(Boolean).join(' · ')),
      h('div.row.wrap', b.status === 'BOOKED' ? chip('booked', 'blue') : chip(b.status.toLowerCase(), 'grey'),
        b.status === 'BOOKED' && S.me.screens.includes('order') ? btn('Seat', () => seat(ctx, b.table || S.settings.tables.find(t => !S.orders.some(o => o.table === t && (o.status === 'OPEN' || o.status === 'BILLED'))) || S.settings.tables[0]), 'small') : null,
        btn('Edit', () => edit(b), 'ghost small'))))) : empty('No bookings coming up.'),
  ];
}
