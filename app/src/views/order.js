// The order screen: ring dishes against seats, hold them, fire a course.
// On a phone the carte and the ticket are two tabs — side by side they leave
// one half-visible dish and a total under the thumb bar.
import { h, ask, toast } from '../core/dom.js';
import { rs, chip, empty, lineName, timeOf, active, btn, money } from './ui.js';

const ui = {}; // per order: { seat, tab, cat }

export function order(ctx) {
  const { S, arg, act, go } = ctx;
  const o = S.orders.find(x => x.id === arg);
  if (!o) {
    const open = S.orders.filter(active);
    return [h('div.head', h('h1', 'Tables')), open.length
      ? h('div.grid.tables', open.map(x => h('a.table.' + x.status.toLowerCase(), { href: '#/order/' + x.id }, h('b', x.table), h('small', `${x.covers} covers`), h('span.amt', rs(x.cost.total)))))
      : empty('Nobody is seated. Seat a table from the floor.'), h('a.button', { href: '#/floor' }, 'Floor')];
  }
  const st = ui[o.id] ||= { seat: null, tab: 'carte', cat: null, q: '' };
  const editable = o.status === 'OPEN';
  const ring = (itemId, extra = {}) => act({ op: 'ring', orderId: o.id, itemId, seat: st.seat, ...extra }, { quiet: true });

  // --- the carte ---
  const menu = S.menu.filter(m => !m.archived);
  const cats = [...new Set(menu.map(m => m.cat))];
  const shown = menu.filter(m => (!st.cat || m.cat === st.cat) && (!st.q || m.name.toLowerCase().includes(st.q.toLowerCase())));
  const options = async m => {
    const v = await ask({ title: m.name, ok: 'Add', fields: [
      { name: 'qty', label: 'Quantity', type: 'number', value: '1', inputmode: 'numeric' },
      m.halfPricePaise ? { name: 'half', label: `Half plate (${rs(m.halfPricePaise)})`, type: 'checkbox' } : null,
      ...(m.mods || []).map((md, i) => ({ name: 'mod' + i, label: md.name + (md.paise ? ` (+${rs(md.paise)})` : ''), type: 'checkbox' })),
      { name: 'note', label: 'Note for the kitchen', placeholder: 'no onion, sauce on the side…' },
    ].filter(Boolean) });
    if (!v) return;
    await ring(m.id, { qty: Number(v.qty) || 1, half: !!v.half, note: v.note, mods: (m.mods || []).filter((_, i) => v['mod' + i]).map(md => md.name) });
  };
  const carte = h('div.carte' + (st.tab === 'carte' ? '.on' : ''),
    h('div.scroller.cats', btn('All', () => { st.cat = null; ctx.paint(); }, st.cat ? 'pill' : 'pill on'),
      cats.map(c => btn(c, () => { st.cat = c; ctx.paint(); }, st.cat === c ? 'pill on' : 'pill'))),
    h('input.search', { type: 'search', placeholder: 'Find a dish', value: st.q, oninput: e => { st.q = e.target.value; }, onchange: () => ctx.paint() }),
    h('div.grid.dishes', shown.map(m => h('div.dish' + (m.out ? '.out' : ''),
      h('button.ring', { disabled: !editable || m.out, 'data-dish': m.name, onclick: () => ring(m.id) },
        h('b', m.name), h('small', m.out ? "86'd" : rs(m.pricePaise) + (m.halfPricePaise ? ` · ½ ${rs(m.halfPricePaise)}` : ''))),
      m.halfPricePaise && editable && !m.out ? h('button.half', { title: 'Half plate', onclick: () => ring(m.id, { half: true }) }, '½') : null,
      editable && !m.out ? h('button.more', { title: 'Options', 'aria-label': `Options for ${m.name}`, onclick: () => options(m) }, '⋯') : null))));

  // --- the ticket ---
  const courses = [...new Set([...S.settings.courses, ...o.lines.map(l => l.course)])];
  const kotState = Object.fromEntries(o.kots.map(k => [k.id, k.state]));
  const lineMenu = async l => {
    const choices = [l.state === 'HELD' && editable ? 'Note' : null, l.state === 'HELD' && editable ? 'Remove' : null,
                     !l.comp && (o.status === 'OPEN' || o.status === 'BILLED') ? 'Comp' : null, !o.invoice ? 'Move to another table' : null].filter(Boolean);
    if (!choices.length) return toast('Nothing can be changed on this line now.');
    const v = await ask({ title: `${l.qty} × ${lineName(l)}`, fields: [{ name: 'what', label: 'Do', type: 'select', options: choices, value: choices[0] }] });
    if (!v) return;
    if (v.what === 'Note') { const n = await ask({ title: 'Note for the kitchen', fields: [{ name: 'note', label: 'Note', value: l.note }] }); if (n) act({ op: 'note', orderId: o.id, lineId: l.id, note: n.note }); }
    if (v.what === 'Remove') act({ op: 'qty', orderId: o.id, lineId: l.id, qty: 0 });
    if (v.what === 'Comp') act({ op: 'comp', orderId: o.id, lineId: l.id });
    if (v.what === 'Move to another table') {
      const targets = S.orders.filter(x => x.status === 'OPEN' && x.id !== o.id);
      if (!targets.length) return toast('No other table is open to move it to. Seat that table first.', 'error');
      const t = await ask({ title: 'Move to which table?', text: 'The money follows the dish. The docket already printed stays as it was.',
                            fields: [{ name: 'to', label: 'Table', type: 'select', options: targets.map(x => ({ value: x.id, label: 'Table ' + x.table })) }] });
      if (t) act({ op: 'move', orderId: o.id, lineId: l.id, toOrderId: t.to });
    }
  };
  const byCourse = courses.map(c => [c, o.lines.filter(l => l.course === c)]).filter(([, ls]) => ls.length);
  const ticket = h('div.ticket' + (st.tab === 'ticket' ? '.on' : ''),
    byCourse.length ? byCourse.map(([c, ls]) => {
      const held = ls.filter(l => l.state === 'HELD');
      return h('div.course', h('div.course-head', h('h3', c), held.length && editable
          ? btn(`Fire ${c} (${held.reduce((a, l) => a + l.qty, 0)})`, () => act({ op: 'fire', orderId: o.id, course: c }), 'fire small', { 'data-fire': c }) : null),
        ls.map(l => h('div.line' + (l.state === 'HELD' ? '.held' : '') + (l.comp ? '.comped' : ''), { 'data-focus': l.state === 'HELD' ? 'held' : '' },
          l.state === 'HELD' && editable
            ? h('span.qty', btn('−', () => act({ op: 'qty', orderId: o.id, lineId: l.id, qty: l.qty - 1 }, { quiet: true }), 'step', { 'aria-label': 'One less' }),
                h('b', l.qty), btn('+', () => act({ op: 'qty', orderId: o.id, lineId: l.id, qty: l.qty + 1 }, { quiet: true }), 'step', { 'aria-label': 'One more' }))
            : h('span.qty', h('b', l.qty + '×')),
          h('button.lname', { onclick: () => lineMenu(l) }, h('span', lineName(l)),
            h('small', [l.seat ? `seat ${l.seat}` : '', ...l.mods.map(m => m.name), l.note, l.movedFrom ? `from table ${l.movedFrom}` : '', l.comp ? `comp: ${l.comp.reason}` : ''].filter(Boolean).join(' · '))),
          h('span.state', l.state === 'HELD' ? chip('held', 'gold') : chip((kotState[l.kotId] || 'fired').toLowerCase(), kotState[l.kotId] === 'READY' ? 'green' : 'blue')),
          h('span.amt', l.comp ? h('s', rs(l.qty * (l.unitPaise + l.mods.reduce((a, m) => a + m.paise, 0)))) : rs(l.qty * (l.unitPaise + l.mods.reduce((a, m) => a + m.paise, 0)))))));
    }) : empty('Nothing rung yet. Tap a dish on the carte.'),
    money([['Food', rs(o.cost.food)], o.cost.discount ? ['Discount', '−' + rs(o.cost.discount)] : null,
           o.cost.service ? [`Service ${o.cost.serviceBp / 100}%`, rs(o.cost.service)] : null,
           ['GST', rs(o.cost.cgst + o.cost.sgst)], ['Total', rs(o.cost.total), 'total']]),
    h('div.row.wrap', editable && o.lines.some(l => l.state === 'HELD') ? btn('Fire everything held', () => act({ op: 'fire', orderId: o.id }), 'fire') : null,
      h('a.button.primary', { href: '#/bill/' + o.id }, o.status === 'OPEN' ? 'Bill' : 'Open the bill')));

  const heldCount = o.lines.filter(l => l.state === 'HELD').length;
  return [
    h('div.head', h('h1', `Table ${o.table}`), h('span.muted', `${o.covers} covers · since ${timeOf(o.openedAt)} · ${o.openedBy}`),
      o.status !== 'OPEN' ? chip(o.status.toLowerCase(), 'gold') : null),
    editable ? h('div.scroller.seats', h('span.muted.small', 'Seat'), btn('Table', () => { st.seat = null; ctx.paint(); }, st.seat ? 'pill' : 'pill on'),
      Array.from({ length: o.covers }, (_, i) => btn(String(i + 1), () => { st.seat = i + 1; ctx.paint(); }, st.seat === i + 1 ? 'pill on' : 'pill', { 'aria-label': `Seat ${i + 1}` }))) : null,
    h('div.switch', btn('Carte', () => { st.tab = 'carte'; ctx.paint(); }, st.tab === 'carte' ? 'on' : ''),
      btn(`Ticket (${o.lines.length})${heldCount ? ` · ${heldCount} held` : ''}`, () => { st.tab = 'ticket'; ctx.paint(); }, st.tab === 'ticket' ? 'on' : '', { 'data-tab': 'ticket' })),
    h('div.order', carte, ticket),
    h('div.row.end', o.status === 'OPEN' ? btn('Cancel table', () => act({ op: 'cancel', orderId: o.id }).then(r => r && go('#/floor')), 'ghost danger-text') : null),
  ];
}
