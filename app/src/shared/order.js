// The order: a table's whole life as one document, and every rule about how it
// may change. Pure — the caller passes the time, the menu, the settings and the
// people involved; nothing here reads a clock, a database or the screen. Both
// tills (the Node server and the browser) run exactly these functions, which
// is the only reason their bills can agree.
//
// Invariant: money only leaves a bill through a function that names the actor,
// the amount, the reason and the approver in an audit entry.

import { pct, fmt, split as splitTotal } from './money.js';
import { cfg } from './config.js';
import { can } from './perms.js';

export class Refusal extends Error {
  constructor(message, extra = {}) { super(message); this.refusal = true; Object.assign(this, extra); }
}
const refuse = (msg, extra) => { throw new Refusal(msg, extra); };

// "Lamb biryani (half)". One helper so the docket, the bill and both screens
// say it the same way.
export const lineName = l => l.name + (l.half ? ' (half)' : '');
export const unitOf = l => l.unitPaise + (l.mods || []).reduce((a, m) => a + m.paise, 0);
export const livePayments = o => (o.payments || []).filter(p => !p.void);

export function costOrder(order, settings) {
  const s = cfg(settings);
  let food = 0, comps = 0;
  const lines = order.lines.map(l => {
    const gross = unitOf(l) * l.qty;
    if (l.comp) comps += gross; else food += gross;
    return { id: l.id, gross, amount: l.comp ? 0 : gross };
  });
  const discount = order.discount ? pct(food, order.discount.bp) : 0;
  const net = food - discount;
  const service = order.serviceCharge === false ? 0 : pct(net, s.serviceChargeBp);
  const taxable = net + service;
  const cgst = pct(taxable, s.cgstBp), sgst = pct(taxable, s.sgstBp);
  const total = taxable + cgst + sgst;
  const paid = livePayments(order).reduce((a, p) => a + p.paise, 0);
  const shares = order.split > 1 ? splitTotal(total, order.split) : null;
  const sharePaid = shares && shares.map((_, i) => livePayments(order).filter(p => p.share === i).reduce((a, p) => a + p.paise, 0));
  return { lines, food, comps, discount, service, taxable, cgst, sgst, total, paid, due: total - paid, shares, sharePaid,
           serviceBp: order.serviceCharge === false ? 0 : s.serviceChargeBp };
}

// The business day a moment belongs to: local to the restaurant, rolling over
// at dayRolloverHour so the 1am table is counted with the evening it started.
export function businessDay(ts, settings) {
  const s = cfg(settings);
  return new Date(ts + s.tzOffsetMinutes * 60000 - s.dayRolloverHour * 3600000).toISOString().slice(0, 10);
}

export function openOrder({ id, table, covers, now, user, device, bookingId }) {
  if (!table) refuse('Pick a table first.');
  return { id, table: String(table), covers: Math.max(1, covers | 0 || 1), status: 'OPEN', openedAt: now, openedBy: user.name,
           device, bookingId: bookingId || null, lines: [], kots: [], payments: [], discount: null, serviceCharge: true,
           split: 1, invoice: null, printedAt: null, printCount: 0, settledAt: null, voidReason: null, updatedAt: now, rev: 1 };
}

// Ability check with the manager's-PIN escape hatch. Returns the approver's
// name (or null when the actor holds the ability themselves).
function need(ability, ctx) {
  if (can(ctx.user.role, ability)) return null;
  if (ctx.approver && can(ctx.approver.role, ability)) return ctx.approver.name;
  refuse("This needs a manager's PIN.", { needPin: ability });
}
const needReason = r => (String(r || '').trim() || refuse('Say why — it goes in the audit trail.', { needReason: true })).slice(0, 200);
const mustBe = (o, status, msg) => { if (o.status !== status) refuse(msg); };
const editable = o => {
  if (o.status === 'VOID') refuse('This table was cancelled.');
  if (o.status !== 'OPEN') refuse('The bill has been raised. A manager can reopen it to change the dishes.');
};
const findLine = (o, id) => o.lines.find(l => l.id === id) || refuse('That dish is no longer on this table.');

export function apply(order, cmd, ctx) {
  const o = structuredClone(order);
  const out = { order: o, audit: [], kots: [] };
  const audit = (op, extra) => out.audit.push({ id: ctx.id(), at: ctx.now, actor: ctx.user.name, op, orderId: o.id, table: o.table,
                                               amount: 0, reason: '', approver: null, ...extra });
  const s = cfg(ctx.settings);
  const before = costOrder(order, ctx.settings);

  switch (cmd.op) {
    case 'ring': {
      editable(o);
      const item = ctx.menu[cmd.itemId] || refuse('That dish is no longer on the menu.');
      if (item.out) refuse(`${item.name} is 86'd — off for tonight.`);
      // A half with no half price is a full plate at the full price, never a quiet discount.
      const half = !!cmd.half && Number.isSafeInteger(item.halfPricePaise) && item.halfPricePaise > 0;
      const mods = (cmd.mods || []).map(n => (item.mods || []).find(m => m.name === n) || refuse(`${n} is not an option on ${item.name}.`));
      const qty = Math.max(1, cmd.qty | 0 || 1);
      const seat = cmd.seat ? cmd.seat | 0 : null, note = String(cmd.note || '').slice(0, 120);
      const key = l => [l.itemId, l.half, l.seat, l.note, l.mods.map(m => m.name).sort().join('|')].join('~');
      const fresh = { id: ctx.id(), itemId: item.id, name: item.name, station: item.station, course: item.course, seat, half,
                      qty, unitPaise: half ? item.halfPricePaise : item.pricePaise, mods, note, comp: null, state: 'HELD',
                      kotId: null, at: ctx.now, by: ctx.user.name };
      const same = o.lines.find(l => l.state === 'HELD' && !l.comp && key(l) === key(fresh));
      if (same) same.qty += qty; else o.lines.push(fresh);
      out.line = same || fresh;
      break;
    }
    case 'qty': {
      editable(o);
      const l = findLine(o, cmd.lineId);
      if (l.state !== 'HELD') refuse('Already with the kitchen. Comp it, or a manager can cancel the table.');
      const q = cmd.qty | 0;
      if (q <= 0) o.lines = o.lines.filter(x => x !== l); else l.qty = q;
      break;
    }
    case 'note': {
      editable(o);
      const l = findLine(o, cmd.lineId);
      if (l.state !== 'HELD') refuse('Already with the kitchen — tell the pass in person.');
      l.note = String(cmd.note || '').slice(0, 120);
      break;
    }
    case 'fire': {
      editable(o);
      const held = o.lines.filter(l => l.state === 'HELD' && (!cmd.course || l.course === cmd.course));
      if (!held.length) refuse(cmd.course ? `Nothing held in ${cmd.course}.` : 'Nothing held to fire.');
      const byStation = {};
      for (const l of held) (byStation[l.station || 'KITCHEN'] ||= []).push(l);
      for (const [station, ls] of Object.entries(byStation)) {
        const kot = { id: ctx.id(), no: `${o.table}/${o.kots.length + 1}`, station, course: cmd.course || ls[0].course,
                      table: o.table, covers: o.covers, captain: ctx.user.name, state: 'FIRED', firedAt: ctx.now,
                      readyAt: null, servedAt: null,
                      items: ls.map(l => ({ lineId: l.id, name: lineName(l), qty: l.qty, seat: l.seat, note: l.note,
                                            mods: l.mods.map(m => m.name) })) };
        ls.forEach(l => { l.state = 'FIRED'; l.kotId = kot.id; });
        o.kots.push(kot); out.kots.push(kot);
      }
      break;
    }
    case 'bump': {
      const k = o.kots.find(k => k.id === cmd.kotId) || refuse('That ticket is gone.');
      if (k.state === 'FIRED') { k.state = 'READY'; k.readyAt = ctx.now; }
      else if (k.state === 'READY') { k.state = 'SERVED'; k.servedAt = ctx.now; }
      else refuse('Already served.');
      break;
    }
    case 'comp': {
      if (o.status !== 'OPEN' && o.status !== 'BILLED') refuse('This bill is closed.');
      const l = findLine(o, cmd.lineId);
      if (l.comp) refuse('Already comped.');
      const reason = needReason(cmd.reason), approver = need('discount', ctx);
      l.comp = { reason, by: ctx.user.name, approvedBy: approver, at: ctx.now };
      audit('comp', { amount: unitOf(l) * l.qty, reason, approver, detail: `${l.qty} × ${lineName(l)}` });
      break;
    }
    case 'discount': {
      if (o.status !== 'OPEN' && o.status !== 'BILLED') refuse('This bill is closed.');
      const bp = cmd.bp | 0;
      if (bp < 0 || bp > 10000) refuse('A discount is between 0% and 100%.');
      const reason = bp ? needReason(cmd.reason) : 'removed';
      const approver = bp > s.discountApprovalBp ? need('discount', ctx) : null;
      o.discount = bp ? { bp, reason, by: ctx.user.name, approvedBy: approver } : null;
      audit('discount', { amount: pct(before.food, bp), reason, approver, detail: `${bp / 100}%` });
      break;
    }
    case 'service': {
      if (o.status !== 'OPEN' && o.status !== 'BILLED') refuse('This bill is closed.');
      if (cmd.on) { o.serviceCharge = true; audit('service-on', {}); break; }
      // 10% of a large bill is worth more than the discount that already needs a manager.
      const reason = needReason(cmd.reason), approver = need('discount', ctx);
      o.serviceCharge = false;
      audit('service-off', { amount: before.service, reason, approver });
      break;
    }
    case 'bill': {
      if (o.status === 'VOID') refuse('This table was cancelled.');
      if (o.status === 'SETTLED') refuse('Already settled.');
      const held = o.lines.filter(l => l.state === 'HELD').length;
      if (held) refuse(`${held} dish${held > 1 ? 'es are' : ' is'} still held. Fire or remove ${held > 1 ? 'them' : 'it'} before billing.`, { focus: 'held' });
      if (!o.lines.length) refuse('Nothing on this table to bill.');
      if (!o.invoice) o.invoice = ctx.invoice || refuse('No invoice number could be given.');
      o.status = 'BILLED'; o.printedAt = ctx.now; o.printCount = (o.printCount || 0) + 1;
      audit('bill', { amount: costOrder(o, ctx.settings).total, detail: o.invoice.no + (o.printCount > 1 ? ` reprint ${o.printCount}` : '') });
      break;
    }
    case 'split': {
      mustBe(o, 'BILLED', 'Raise the bill before splitting it.');
      // Each payment is taken against one share; re-cutting under it orphans money.
      if (livePayments(o).length) refuse('Money has already been taken against this bill, so it cannot be re-split.');
      const n = cmd.n | 0;
      if (n < 1 || n > 30) refuse('Split between 1 and 30 ways.');
      o.split = n;
      break;
    }
    case 'pay': {
      mustBe(o, 'BILLED', o.status === 'SETTLED' ? 'Already settled.' : 'Raise the bill before taking payment.');
      // An unknown tender becomes its own column in the takings and is never counted at close.
      if (!s.tenders.includes(cmd.tender)) refuse(`${cmd.tender || 'That'} is not a way this restaurant takes money.`);
      const paise = cmd.paise;
      if (!Number.isSafeInteger(paise) || paise <= 0) refuse('Enter the amount received.');
      if (paise > before.due) refuse(before.due ? `Only ₹${fmt(before.due)} is left to pay.` : 'Nothing is left to pay.', { focus: 'due' });
      let share = null;
      if (before.shares) {
        share = cmd.share | 0;
        if (share < 0 || share >= before.shares.length) refuse('Pick whose share this is.');
        const left = before.shares[share] - before.sharePaid[share];
        if (paise > left) refuse(`Share ${share + 1} has only ₹${fmt(left)} left.`);
      }
      o.payments.push({ id: ctx.id(), tender: cmd.tender, paise, share, at: ctx.now, by: ctx.user.name, void: null });
      audit('pay', { amount: paise, detail: cmd.tender + (share !== null ? ` share ${share + 1}` : '') });
      if (costOrder(o, ctx.settings).due === 0) { o.status = 'SETTLED'; o.settledAt = ctx.now; }
      break;
    }
    case 'unpay': {
      // Record the cash, pocket the notes, delete the line: the classic till fraud.
      mustBe(o, 'BILLED', o.status === 'SETTLED' ? 'Reopen the bill first (needs a manager).' : 'No payment to remove.');
      const p = livePayments(o).find(p => p.id === cmd.paymentId) || refuse('That payment is not on this bill.');
      const reason = needReason(cmd.reason), approver = need('void', ctx);
      p.void = { reason, by: ctx.user.name, approvedBy: approver, at: ctx.now }; // kept, not deleted: payments merge across devices
      audit('unpay', { amount: p.paise, reason, approver, detail: p.tender });
      break;
    }
    case 'reopen': {
      const reason = needReason(cmd.reason);
      if (o.status === 'SETTLED') { const approver = need('void', ctx); o.status = 'BILLED'; o.settledAt = null; audit('reopen', { reason, approver, amount: before.total }); }
      else if (o.status === 'BILLED') {
        if (livePayments(o).length) refuse('Remove the payments before reopening the dishes.');
        const approver = need('void', ctx); o.status = 'OPEN'; audit('reopen', { reason, approver, amount: before.total });
      } else refuse('This table is not billed.');
      break;
    }
    case 'cancel': {
      if (o.status === 'SETTLED') refuse("A settled bill can't be cancelled. A manager can reopen it instead.");
      if (o.status === 'VOID') refuse('Already cancelled.');
      if (livePayments(o).length) refuse('Money has been taken on this table. Remove the payments first (needs a manager).');
      const reason = needReason(cmd.reason);
      const seen = o.lines.some(l => l.state !== 'HELD') || o.printedAt;
      const approver = seen ? need('void', ctx) : null;
      o.status = 'VOID'; o.voidReason = reason;
      audit('cancel', { amount: before.total, reason, approver });
      break;
    }
    case 'move': {
      // The money follows the dish; the docket does not — it was printed for this table.
      if (o.invoice) refuse('This bill has been raised; moving a dish would change a total the guest has seen.');
      const to = ctx.other || refuse('Pick the table it should go to.');
      if (to.id === o.id) refuse('That is the same table.');
      if (to.status !== 'OPEN') refuse(`Table ${to.table}'s bill has been raised.`);
      const l = findLine(o, cmd.lineId), approver = need('move', ctx);
      o.lines = o.lines.filter(x => x !== l);
      const t = out.other = structuredClone(to);
      t.lines.push({ ...l, seat: null, movedFrom: o.table, movedAt: ctx.now, movedBy: ctx.user.name });
      t.updatedAt = ctx.now; t.rev = (t.rev || 0) + 1;
      audit('move', { amount: unitOf(l) * l.qty, approver, detail: `${l.qty} × ${lineName(l)} to table ${t.table}` });
      break;
    }
    default: refuse('Unknown command.');
  }
  const after = costOrder(o, ctx.settings);
  if (after.paid > after.total) refuse('That would leave the table paid more than its bill.');
  o.updatedAt = ctx.now; o.rev = (o.rev || 0) + 1;
  return out;
}

// --- reports ---------------------------------------------------------------

export function takings(orders, day, settings) {
  const s = cfg(settings);
  const r = { day, bills: 0, covers: 0, food: 0, comps: 0, discount: 0, service: 0, cgst: 0, sgst: 0, total: 0,
              byTender: Object.fromEntries(s.tenders.map(t => [t, 0])), voids: [], open: 0, list: [] };
  for (const o of orders) {
    if (o.status === 'VOID') { if (businessDay(o.openedAt, s) === day) r.voids.push({ table: o.table, reason: o.voidReason }); continue; }
    if (o.status !== 'SETTLED') { if (businessDay(o.openedAt, s) === day) r.open++; continue; }
    if (businessDay(o.settledAt, s) !== day) continue;
    const c = costOrder(o, s);
    r.bills++; r.covers += o.covers;
    for (const k of ['food', 'comps', 'discount', 'service', 'cgst', 'sgst', 'total']) r[k] += c[k];
    for (const p of livePayments(o)) r.byTender[p.tender] = (r.byTender[p.tender] || 0) + p.paise;
    r.list.push({ invoice: o.invoice.no, table: o.table, covers: o.covers, total: c.total, settledAt: o.settledAt,
                  tenders: livePayments(o).map(p => p.tender).join('+') });
  }
  r.list.sort((a, b) => a.settledAt - b.settledAt);
  return r;
}

// Hours are derived from the two timestamps, never stored; an open spell counts to now.
export const spellMs = (spells, now) => (spells || []).reduce((a, sp) => a + ((sp.out || now) - sp.in), 0);
