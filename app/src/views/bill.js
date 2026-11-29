// Bills: the list of today's tables, and one table's bill — discount, service,
// raise and print, split, take payment, and the manager's corrections.
import { h, ask, confirmBox, toast } from '../core/dom.js';
import { parse } from '../shared/money.js';
import { rs, chip, empty, lineName, timeOf, statusChip, btn, money, card } from './ui.js';

export function bills({ S }) {
  const order = ['BILLED', 'OPEN', 'SETTLED', 'VOID'];
  const list = [...S.orders].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.updatedAt - a.updatedAt);
  return [h('div.head', h('h1', 'Bills'), h('span.muted', 'today')),
    list.length ? h('div.table-wrap', h('table.data', h('thead', h('tr', ['Table', 'Status', 'Invoice', 'Total', 'Due'].map(x => h('th', x)))),
      h('tbody', list.map(o => h('tr', { onclick: () => { location.hash = '#/bill/' + o.id; } },
        h('td', h('a', { href: '#/bill/' + o.id }, o.table)), h('td', statusChip(o.status)), h('td', o.invoice?.no || '—'),
        h('td.num', rs(o.cost.total)), h('td.num', o.status === 'VOID' ? '—' : rs(o.cost.due)))))))
      : empty('No bills yet today.')];
}

function printBill(S, o) {
  const s = S.settings, c = o.cost;
  const sheet = h('div.print-bill',
    h('h2', s.restaurant), s.address ? h('p', s.address) : null, s.gstin ? h('p', 'GSTIN ' + s.gstin) : null,
    h('p', `${o.invoice?.no || ''} · Table ${o.table} · ${o.covers} covers`), h('p', new Date(o.printedAt || S.now).toLocaleString('en-IN')),
    h('table', o.lines.map(l => h('tr', h('td', `${l.qty} × ${lineName(l)}${l.comp ? ' (comp)' : ''}`),
      h('td.num', rs(l.comp ? 0 : l.qty * (l.unitPaise + l.mods.reduce((a, m) => a + m.paise, 0))))))),
    money([['Food', rs(c.food)], c.discount ? [`Discount ${o.discount.bp / 100}%`, '−' + rs(c.discount)] : null,
           c.service ? [`Service charge ${c.serviceBp / 100}%`, rs(c.service)] : null,
           [`CGST ${s.cgstBp / 100}%`, rs(c.cgst)], [`SGST ${s.sgstBp / 100}%`, rs(c.sgst)], ['Total', rs(c.total), 'total']]),
    c.shares ? h('p', `Split ${c.shares.length} ways: ${c.shares.map(rs).join(' / ')}`) : null,
    h('p', 'Thank you for dining with us.'));
  document.querySelector('.print-bill')?.remove();
  document.body.append(sheet);
  window.print();
}

export function bill(ctx) {
  const { S, arg, act, go } = ctx;
  const o = S.orders.find(x => x.id === arg);
  if (!o) return [h('h1', 'Bill'), empty('That table is not in today\'s bills.'), h('a.button', { href: '#/bills' }, 'All bills')];
  const c = o.cost, s = S.settings, id = o.id;
  const live = o.payments.filter(p => !p.void);

  const discount = async () => {
    const v = await ask({ title: 'Discount', text: `Up to ${s.discountApprovalBp / 100}% needs no approval.`, fields: [
      { name: 'pct', label: 'Percent off the food', type: 'number', value: String((o.discount?.bp || 0) / 100), inputmode: 'decimal' },
      { name: 'reason', label: 'Reason', value: o.discount?.reason || '' }] });
    if (!v) return;
    const bp = Math.round(Number(v.pct) * 100);
    act({ op: 'discount', orderId: id, bp, reason: v.reason });
  };
  const pay = async (tender, share = null) => {
    const left = share === null ? c.due : c.shares[share] - c.sharePaid[share];
    const v = await ask({ title: `${tender}${share !== null ? ` · share ${share + 1}` : ''}`, ok: 'Take payment',
                          fields: [{ name: 'amt', label: 'Amount received (₹)', value: (left / 100).toFixed(2), inputmode: 'decimal', required: true }] });
    if (!v) return;
    const paise = parse(v.amt);
    if (paise === null || paise <= 0) return toast('Enter the amount in rupees, like 1250 or 1250.50.', 'error');
    const r = await act({ op: 'pay', orderId: id, tender, paise, share });
    if (r && share === null && paise === c.due) go('#/floor');
  };

  const actions = [];
  if (o.status === 'OPEN' || o.status === 'BILLED') {
    actions.push(btn(o.discount ? `Discount ${o.discount.bp / 100}%` : 'Discount', discount, 'ghost'),
      btn(o.serviceCharge === false ? 'Add service charge' : 'Remove service charge',
          () => act({ op: 'service', orderId: id, on: o.serviceCharge === false }), 'ghost'));
  }
  if (o.status === 'OPEN') actions.push(btn('Raise bill', async () => { const r = await act({ op: 'bill', orderId: id }); if (r) { await ctx.refresh(); printBill(ctx.S, ctx.S.orders.find(x => x.id === id)); } }, 'primary', { 'data-action': 'raise' }));
  if (o.status === 'BILLED' || o.status === 'SETTLED') actions.push(btn('Print', () => o.status === 'BILLED' ? act({ op: 'bill', orderId: id }).then(r => r && printBill(ctx.S, ctx.S.orders.find(x => x.id === id))) : printBill(S, o), 'ghost'));
  if (o.status === 'BILLED' && !live.length) actions.push(btn('Split', async () => {
    const v = await ask({ title: 'Split the bill', fields: [{ name: 'n', label: 'How many ways', type: 'number', value: String(o.split > 1 ? o.split : o.covers), inputmode: 'numeric' }] });
    if (v) act({ op: 'split', orderId: id, n: Number(v.n) });
  }, 'ghost'));
  if (o.status === 'BILLED' || o.status === 'SETTLED') actions.push(btn('Reopen', () => act({ op: 'reopen', orderId: id }), 'ghost'));
  if (o.status === 'OPEN' || o.status === 'BILLED') actions.push(btn('Cancel table', async () => {
    if (await confirmBox(`Cancel table ${o.table}?`, 'The table is kept, marked cancelled, and left out of the takings.', 'Cancel table', true))
      act({ op: 'cancel', orderId: id }).then(r => r && go('#/floor'));
  }, 'ghost danger-text'));

  return [
    h('div.head', h('h1', `Table ${o.table}`), statusChip(o.status), o.invoice ? chip(o.invoice.no + (o.invoice.source === 'DEVICE' ? ' (this device)' : ''), '') : null),
    h('div.bill-grid',
      card(h('h2', 'Bill'), o.lines.length ? h('ul.lines', o.lines.map(l => h('li' + (l.state === 'HELD' ? '.held' : ''), { 'data-focus': l.state === 'HELD' ? 'held' : '' },
          h('span', `${l.qty} × ${lineName(l)}`, l.comp ? chip('comp', 'grey') : null, l.state === 'HELD' ? chip('held', 'gold') : null),
          h('span.num', rs(l.comp ? 0 : l.qty * (l.unitPaise + l.mods.reduce((a, m) => a + m.paise, 0))))))) : empty('Nothing rung yet.'),
        money([['Food', rs(c.food)], c.comps ? ['Comps (not charged)', rs(c.comps)] : null,
               c.discount ? [`Discount ${o.discount.bp / 100}% · ${o.discount.reason}`, '−' + rs(c.discount)] : null,
               [`Service ${c.serviceBp / 100}%`, rs(c.service)], [`CGST ${s.cgstBp / 100}%`, rs(c.cgst)], [`SGST ${s.sgstBp / 100}%`, rs(c.sgst)],
               ['Total', rs(c.total), 'total'], c.paid ? ['Paid', rs(c.paid)] : null, o.status !== 'VOID' ? ['To pay', rs(c.due), 'due'] : null]),
        o.status === 'VOID' ? h('p.muted', 'Cancelled: ' + o.voidReason) : null,
        h('div.row.wrap', actions),
        o.status === 'OPEN' ? h('a.button.ghost', { href: '#/order/' + id }, 'Back to the order') : null),
      o.status === 'BILLED' || live.length || o.payments.length ? card(h('h2', 'Payment'),
        o.status === 'BILLED' ? h('div', { 'data-focus': 'due' },
          c.shares ? h('div.shares', c.shares.map((amt, i) => h('div.share', h('b', `Share ${i + 1}`), h('span', `${rs(c.sharePaid[i])} of ${rs(amt)}`),
              c.sharePaid[i] < amt ? h('div.row.wrap', s.tenders.map(t => btn(t, () => pay(t, i), 'small'))) : chip('paid', 'green'))))
            : h('div.row.wrap.tenders', s.tenders.map(t => btn(t, () => pay(t), 'tender', { 'data-tender': t }))),
          h('p.muted', `There is still ${rs(c.due)} to pay.`)) : null,
        h('ul.payments', o.payments.map(p => h('li' + (p.void ? '.voided' : ''),
          h('span', `${p.tender} ${rs(p.paise)}`, p.share !== null ? ` · share ${p.share + 1}` : '', h('small.muted', ` ${timeOf(p.at)} · ${p.by}`),
            p.void ? h('small', ` — removed by ${p.void.by}${p.void.approvedBy ? ', approved by ' + p.void.approvedBy : ''}: ${p.void.reason}`) : null),
          !p.void && o.status === 'BILLED' ? btn('Remove', () => act({ op: 'unpay', orderId: id, paymentId: p.id }), 'ghost small danger-text') : null)))) : null),
  ];
}
