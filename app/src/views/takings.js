// The takings — the owner's page. The server refuses it to everybody else.
import { h, ask } from '../core/dom.js';
import { parse } from '../shared/money.js';
import { rs, btn, card, money, empty, timeOf } from './ui.js';
import { download } from '../net/till/local.js';

let day = null;

// A file from the till: the server streams it; the browser till hands back the text.
export async function saveFile(ctx, route, body, name, type) {
  if (ctx.till.mode === 'server') return ctx.till.download(route.split(' ')[1].slice(1) + '?' + new URLSearchParams(body), name);
  const r = await ctx.call(route, body);
  if (r) download(name, r.csv ?? JSON.stringify(r), type);
}

export async function takingsView(ctx) {
  const { S, call } = ctx;
  day ||= S.today;
  const r = await call('GET /api/takings', { day });
  const log = await call('GET /api/audit', { day });
  if (!r) return empty('Could not load the takings.');
  const close = async () => {
    const v = await ask({ title: `Close ${day}`, text: `Cash taken today: ${rs(r.byTender.CASH || 0)}. Count the drawer.`,
                          fields: [{ name: 'cash', label: 'Cash counted (₹)', inputmode: 'decimal', required: true }], ok: 'Close the day' });
    if (!v) return;
    if (await call('POST /api/close-day', { day, cashCounted: parse(v.cash) ?? -1 })) ctx.paint();
  };
  return [
    h('div.head', h('h1', 'Takings'), h('input', { type: 'date', value: day, max: S.today, 'aria-label': 'Business day', onchange: e => { day = e.target.value || S.today; ctx.paint(); } })),
    h('div.grid.stats', [['Takings', rs(r.total)], ['Bills', r.bills], ['Covers', r.covers], ['Per cover', r.covers ? rs(Math.round(r.total / r.covers)) : '—']]
      .map(([k, v]) => h('div.stat', h('small', k), h('b', v)))),
    h('div.bill-grid',
      card(h('h2', 'Where it came from'), money([['Food', rs(r.food)], ['Discounts', '−' + rs(r.discount)], ['Service charge', rs(r.service)],
        ['CGST', rs(r.cgst)], ['SGST', rs(r.sgst)], ['Total', rs(r.total), 'total'], ['Comps (not charged)', rs(r.comps)]])),
      card(h('h2', 'How it was paid'), money(Object.entries(r.byTender).map(([t, v]) => [t, rs(v)])),
        r.shift ? h('p', `Closed by ${r.shift.by}: counted ${rs(r.shift.cashCounted)}, expected ${rs(r.shift.cashExpected)}, `, h('b', `difference ${rs(r.shift.variance)}`))
                : h('div.row.wrap', r.open ? h('p.muted', `${r.open} table(s) still open.`) : null, btn('Close the day', close, 'primary')))),
    r.voids.length ? card(h('h2', 'Cancelled tables'), h('ul.list', r.voids.map(v => h('li', `Table ${v.table}: ${v.reason}`)))) : null,
    card(h('h2', 'Bills'), r.list.length ? h('div.table-wrap', h('table.data', h('thead', h('tr', ['Invoice', 'Table', 'Covers', 'Paid by', 'Time', 'Total'].map(x => h('th', x)))),
      h('tbody', r.list.map(b => h('tr', h('td', b.invoice), h('td', b.table), h('td', b.covers), h('td', b.tenders), h('td', timeOf(b.settledAt)), h('td.num', rs(b.total))))))) : empty('No settled bills this day.'),
      h('div.row.wrap', btn('Export this day for Excel', () => saveFile(ctx, 'GET /api/export', { from: day, to: day }, `saba-bills-${day}.csv`, 'text/csv'), 'ghost'),
        btn('Export everything', () => saveFile(ctx, 'GET /api/export', {}, 'saba-bills-all.csv', 'text/csv'), 'ghost'))),
    card(h('h2', 'Audit trail'), log?.entries.length ? h('div.table-wrap', h('table.data', h('thead', h('tr', ['Time', 'Who', 'What', 'Table', 'Amount', 'Reason', 'Approved by'].map(x => h('th', x)))),
      h('tbody', log.entries.map(a => h('tr', h('td', timeOf(a.at)), h('td', a.actor), h('td', a.op + (a.detail ? ` · ${a.detail}` : '')), h('td', a.table || ''),
        h('td.num', a.amount ? rs(a.amount) : ''), h('td', a.reason || ''), h('td', a.approver || '')))))) : empty('Nothing recorded this day.')),
  ];
}
