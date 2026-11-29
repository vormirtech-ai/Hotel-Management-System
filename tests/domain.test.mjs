import assert from 'node:assert/strict';
import { suite, refused } from './lib.mjs';
import { parse, fmt, pct, distribute, split } from '../app/src/shared/money.js';
import { apply, openOrder, costOrder, businessDay, takings, lineName, spellMs } from '../app/src/shared/order.js';
import { STARTER_CARTE } from '../app/src/shared/carte.js';
import { weakPin } from '../app/src/shared/handlers.js';

suite('money', t => {
  t('parse and format round-trip', () => {
    assert.equal(parse('1,234.5'), 123450); assert.equal(parse('₹ 12'), 1200); assert.equal(parse('0.07'), 7);
    assert.equal(parse('12.345'), null); assert.equal(parse('abc'), null); assert.equal(parse(''), null);
    assert.equal(fmt(123456789), '12,34,567.89'); assert.equal(fmt(5), '0.05'); assert.equal(fmt(-150), '-1.50'); assert.equal(fmt(100000), '1,000.00');
  });
  t('percent rounds half away from zero in integers', () => {
    assert.equal(pct(1005, 1000), 101); assert.equal(pct(1004, 1000), 100); assert.equal(pct(-1005, 1000), -101); assert.equal(pct(33333, 250), 833);
  });
  t('distribute: parts always sum to the whole', () => {
    for (let total = 0; total < 400; total += 7)
      for (const w of [[1, 1, 1], [3, 0, 7], [1], [0, 0], [5, 5, 5, 5, 1], [1, 2, 3, 4, 5, 6, 7]]) {
        const parts = distribute(total, w);
        assert.equal(parts.reduce((a, b) => a + b, 0), total, `${total} over ${w}`);
        w.forEach((x, i) => { if (x === 0 && w.some(Boolean)) assert.equal(parts[i], 0); });
      }
  });
  t('distribute: remainder of 1 paisa, zero weight, all-zero weights, negatives', () => {
    assert.deepEqual(distribute(10, [1, 1, 1]), [4, 3, 3]);
    assert.deepEqual(distribute(1, [1, 1, 1, 1]), [1, 0, 0, 0]);
    assert.deepEqual(distribute(100, [0, 1, 0]), [0, 100, 0]);
    assert.deepEqual(distribute(5, [0, 0]), [3, 2]);
    assert.deepEqual(distribute(-10, [1, 1, 1]), [-4, -3, -3]);
    assert.equal(distribute(Number.MAX_SAFE_INTEGER, [3, 7]).reduce((a, b) => a + b), Number.MAX_SAFE_INTEGER);
  });
  t('a split bill adds back to the unsplit total with awkward numbers', () => {
    for (const total of [1, 99999, 734517, 123457]) for (let n = 1; n <= 9; n++) {
      const s = split(total, n);
      assert.equal(s.reduce((a, b) => a + b, 0), total); assert.ok(Math.max(...s) - Math.min(...s) <= 1);
    }
  });
});

// A small world for the rules: a captain, a manager, a menu.
let n = 0;
const id = () => 'x' + ++n;
const menu = Object.fromEntries(STARTER_CARTE.map(m => [m.id, m]));
const captain = { id: 'c', name: 'Asha', role: 'captain' }, manager = { id: 'm', name: 'Vikram', role: 'manager' };
const waiter = { id: 'w', name: 'Ravi', role: 'waiter' };
const now = Date.UTC(2026, 10, 20, 14, 0);
const ctx = (extra = {}) => ({ menu, settings: {}, user: captain, approver: null, now, id, ...extra });
const seat = () => openOrder({ id: id(), table: '4', covers: 3, now, user: captain, device: 'T1' });
const go = (o, cmd, extra) => apply(o, cmd, ctx(extra)).order;
const no = (o, cmd, extra, re) => refused((async () => apply(o, cmd, ctx(extra)))(), re);

suite('order', t => {
  t('ringing the same dish twice merges; half and full are separate lines', () => {
    let o = go(seat(), { op: 'ring', itemId: 'm8' });
    o = go(o, { op: 'ring', itemId: 'm8' });
    o = go(o, { op: 'ring', itemId: 'm8', half: true });
    o = go(o, { op: 'ring', itemId: 'm8', half: true });
    assert.equal(o.lines.length, 2);
    assert.deepEqual(o.lines.map(l => [lineName(l), l.qty, l.unitPaise]), [['Lamb dum biryani', 2, 89500], ['Lamb dum biryani (half)', 2, 52500]]);
  });
  t('a half of a dish with no half price is a full plate at full price', () => {
    const o = go(seat(), { op: 'ring', itemId: 'm2', half: true });
    assert.equal(o.lines[0].half, false); assert.equal(o.lines[0].unitPaise, 125000); assert.equal(lineName(o.lines[0]), 'Tandoori jhinga');
  });
  t("an 86'd dish is refused", async () => {
    await no(seat(), { op: 'ring', itemId: 'm1' }, { menu: { ...menu, m1: { ...menu.m1, out: true } } }, /86/);
  });
  t('firing makes one KOT per station and only from held lines of that course', () => {
    let o = seat();
    for (const itemId of ['m1', 'm3', 'm12', 'm8']) o = go(o, { op: 'ring', itemId });
    const r = apply(o, { op: 'fire', course: 'Starters' }, ctx());
    assert.deepEqual(r.kots.map(k => k.station), ['TANDOOR']);
    assert.equal(r.kots[0].items.length, 2);
    assert.equal(r.order.lines.filter(l => l.state === 'HELD').length, 2);
    const r2 = apply(r.order, { op: 'fire' }, ctx());
    assert.deepEqual(r2.kots.map(k => k.station).sort(), ['BAR', 'KITCHEN']);
    assert.equal(r2.kots[0].no, '4/2');
  });
  t('a fired line cannot be quietly removed', async () => {
    let o = go(go(seat(), { op: 'ring', itemId: 'm1' }), { op: 'fire' });
    await no(o, { op: 'qty', lineId: o.lines[0].id, qty: 0 }, {}, /kitchen/);
  });
  t('bump moves FIRED → READY → SERVED', () => {
    let o = go(go(seat(), { op: 'ring', itemId: 'm1' }), { op: 'fire' });
    const k = o.kots[0].id;
    o = go(o, { op: 'bump', kotId: k }); assert.equal(o.kots[0].state, 'READY');
    o = go(o, { op: 'bump', kotId: k }); assert.equal(o.kots[0].state, 'SERVED');
  });

  const billed = (extra = {}) => {
    let o = seat();
    o = go(o, { op: 'ring', itemId: 'm8', qty: 2 }); o = go(o, { op: 'ring', itemId: 'm9', qty: 3 });
    o = go(o, { op: 'fire' });
    return go(o, { op: 'bill' }, { invoice: { no: 'INV-0001', source: 'SHARED', at: now }, ...extra });
  };
  t('the bill: food, service on the discounted amount, GST on both', () => {
    const c = costOrder(billed(), {});
    assert.equal(c.food, 2 * 89500 + 3 * 12500);            // 216,500
    assert.equal(c.service, 21650); assert.equal(c.cgst, 5954); assert.equal(c.sgst, 5954);
    assert.equal(c.total, 216500 + 21650 + 5954 + 5954);
  });
  t('a bill with nothing on it, or with held dishes, is refused', async () => {
    await no(seat(), { op: 'bill' }, { invoice: { no: 'X' } }, /Nothing/);
    await no(go(seat(), { op: 'ring', itemId: 'm1' }), { op: 'bill' }, { invoice: { no: 'X' } }, /still held/);
  });
  t('a discount above the threshold needs a manager; within it, a captain may', async () => {
    const o = billed();
    const e = await no(o, { op: 'discount', bp: 1500, reason: 'regulars' }, {}, /manager/);
    assert.ok(e.needPin);
    assert.equal(go(o, { op: 'discount', bp: 1500, reason: 'regulars' }, { approver: manager }).discount.approvedBy, 'Vikram');
    assert.equal(go(o, { op: 'discount', bp: 1000, reason: 'regulars' }).discount.approvedBy, null);
    await no(o, { op: 'discount', bp: 500 }, {}, /why/);
  });
  t('removing the service charge needs a manager and a reason, and is audited', async () => {
    const o = billed();
    await no(o, { op: 'service', on: false, reason: 'complaint' }, {}, /manager/);
    const r = apply(o, { op: 'service', on: false, reason: 'complaint' }, ctx({ approver: manager }));
    assert.equal(costOrder(r.order, {}).service, 0);
    assert.deepEqual([r.audit[0].op, r.audit[0].amount, r.audit[0].approver, r.audit[0].reason], ['service-off', 21650, 'Vikram', 'complaint']);
  });
  t('payments: known tenders only, never more than due, settle at zero, audited', async () => {
    let o = billed();
    const due = costOrder(o, {}).total;
    await no(o, { op: 'pay', tender: 'VOUCHER', paise: 100 }, {}, /not a way/);
    await no(o, { op: 'pay', tender: 'CASH', paise: due + 1 }, {}, /left to pay/);
    const r = apply(o, { op: 'pay', tender: 'CASH', paise: 100000 }, ctx());
    assert.deepEqual([r.audit[0].op, r.audit[0].amount, r.audit[0].actor], ['pay', 100000, 'Asha']);
    o = go(r.order, { op: 'pay', tender: 'UPI', paise: due - 100000 });
    assert.equal(o.status, 'SETTLED'); assert.equal(costOrder(o, {}).due, 0);
  });
  t('removing a payment needs a manager and a reason; the line is kept, marked void', async () => {
    const o = go(billed(), { op: 'pay', tender: 'CASH', paise: 50000 });
    const pid = o.payments[0].id;
    await no(o, { op: 'unpay', paymentId: pid, reason: 'wrong table' }, {}, /manager/);
    await no(o, { op: 'unpay', paymentId: pid }, { approver: manager }, /why/);
    const r = apply(o, { op: 'unpay', paymentId: pid, reason: 'wrong table' }, ctx({ approver: manager }));
    assert.equal(r.order.payments.length, 1); assert.equal(r.order.payments[0].void.approvedBy, 'Vikram');
    assert.equal(costOrder(r.order, {}).paid, 0);
    assert.deepEqual([r.audit[0].op, r.audit[0].amount], ['unpay', 50000]);
  });
  t('a paid bill cannot be re-split; an unpaid one splits into shares that add up', async () => {
    const o = go(billed(), { op: 'split', n: 3 });
    const c = costOrder(o, {});
    assert.equal(c.shares.reduce((a, b) => a + b), c.total);
    const p = go(o, { op: 'pay', tender: 'CARD', paise: c.shares[1], share: 1 });
    await no(p, { op: 'split', n: 2 }, {}, /re-split/);
    await no(o, { op: 'pay', tender: 'CARD', paise: c.shares[0] + 1, share: 0 }, {}, /Share 1/);
  });
  t('moving a dish: money follows, docket stays, refused off an invoiced bill', async () => {
    let a = go(go(seat(), { op: 'ring', itemId: 'm6', seat: 2 }), { op: 'fire' });
    const b = openOrder({ id: id(), table: '6', covers: 2, now, user: captain });
    await no(a, { op: 'move', lineId: a.lines[0].id }, { other: b }, /manager/);
    const r = apply(a, { op: 'move', lineId: a.lines[0].id }, ctx({ user: manager, other: b }));
    assert.equal(r.order.lines.length, 0); assert.equal(r.order.kots[0].items[0].name, 'Nalli nihari');
    const moved = r.other.lines[0];
    assert.deepEqual([moved.seat, moved.movedFrom, moved.movedBy], [null, '4', 'Vikram']);
    assert.equal(r.audit[0].op, 'move');
    await no(billed(), { op: 'move', lineId: billed().lines[0].id }, { user: manager, other: b }, /bill has been raised/);
  });
  t('cancelling: free before the kitchen sees it, a manager after, never once settled', async () => {
    const fresh = go(seat(), { op: 'ring', itemId: 'm1' });
    assert.equal(go(fresh, { op: 'cancel', reason: 'left' }).status, 'VOID');
    const fired = go(fresh, { op: 'fire' });
    await no(fired, { op: 'cancel', reason: 'left' }, {}, /manager/);
    assert.equal(go(fired, { op: 'cancel', reason: 'left' }, { approver: manager }).voidReason, 'left');
    const settled = go(billed(), { op: 'pay', tender: 'CASH', paise: costOrder(billed(), {}).total });
    await no(settled, { op: 'cancel', reason: 'x' }, { approver: manager }, /reopen/);
  });
  t('comp needs a manager; the comped line costs nothing and is counted as a comp', async () => {
    const o = billed();
    await no(o, { op: 'comp', lineId: o.lines[1].id, reason: 'burnt' }, {}, /manager/);
    const c = costOrder(go(o, { op: 'comp', lineId: o.lines[1].id, reason: 'burnt' }, { approver: manager }), {});
    assert.equal(c.food, 179000); assert.equal(c.comps, 37500);
  });
  t('the service charge rate comes from the settings passed in, not a constant', () => {
    assert.equal(costOrder(billed(), { serviceChargeBp: 500 }).service, 10825);
  });
});

suite('days-and-reports', t => {
  t('the business day rolls over at 4am local, not midnight', () => {
    const ist = (d, h, m = 0) => Date.UTC(2026, 10, d, h, m) - 330 * 60000;
    assert.equal(businessDay(ist(20, 23), {}), '2026-11-20');
    assert.equal(businessDay(ist(21, 1, 30), {}), '2026-11-20');
    assert.equal(businessDay(ist(21, 4, 0), {}), '2026-11-21');
  });
  t('takings count settled bills by tender, leave voids out, and count open tables', () => {
    const s = {};
    let a = openOrder({ id: 'a', table: '1', covers: 2, now, user: captain });
    a = go(go(go(a, { op: 'ring', itemId: 'm5' }), { op: 'fire' }), { op: 'bill' }, { invoice: { no: 'INV-1' } });
    a = go(a, { op: 'pay', tender: 'CASH', paise: costOrder(a, s).total });
    const v = go(go(openOrder({ id: 'v', table: '2', covers: 1, now, user: captain }), { op: 'ring', itemId: 'm5' }), { op: 'cancel', reason: 'walked out' });
    const open = openOrder({ id: 'o', table: '3', covers: 1, now, user: captain });
    const r = takings([a, v, open], businessDay(now, s), s);
    assert.equal(r.bills, 1); assert.equal(r.total, costOrder(a, s).total); assert.equal(r.byTender.CASH, r.total);
    assert.deepEqual(r.voids, [{ table: '2', reason: 'walked out' }]); assert.equal(r.open, 1);
    assert.equal(takings([], '2026-01-01', s).total, 0);
  });
  t('hours are derived, and an open spell counts up to now', () => {
    assert.equal(spellMs([{ in: 0, out: 3600000 }, { in: 7200000, out: null }], 9000000), 3600000 + 1800000);
  });
  t('guessable PINs are refused', () => {
    for (const p of ['1234', '4321', '0000', '1111', '2024', '1999', '1212', '6789', '12', 'abcd']) assert.ok(weakPin(p), p);
    for (const p of ['4826', '7351', '90317']) assert.equal(weakPin(p), null, p);
  });
});
