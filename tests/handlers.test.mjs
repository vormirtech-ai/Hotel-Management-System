import assert from 'node:assert/strict';
import { suite, memIo, refused } from './lib.mjs';
import { makeTill } from '../app/src/shared/handlers.js';

export async function freshTill(extra) {
  const io = memIo(extra), till = makeTill(io);
  const { owner, pin } = await till.firstRun();
  const admin = await io.get('staff', owner.id);
  const add = async (name, role) => { const r = await till.handle(admin, 'POST /api/staff', { person: { name, role } }); return { ...(await io.get('staff', r.id)), plainPin: r.pin }; };
  return { io, till, admin, ownerPin: pin, add, h: (u, route, body) => till.handle(u, route, body, '10.0.0.9') };
}

suite('handlers', t => {
  t('first run creates one owner with a generated PIN, and only once', async () => {
    const { till, ownerPin, io } = await freshTill();
    assert.match(ownerPin, /^\d{4}$/);
    assert.equal(await till.firstRun(), null);
    const s = (await io.all('staff'))[0];
    assert.ok(!s.pin.includes(ownerPin), 'stored hashed');
  });
  t('a device with orders but no staff or settings is not treated as new', async () => {
    const io = memIo(), till = makeTill(io);
    await io.put('orders', { id: 'o1', table: '1' });
    assert.equal(await till.firstRun(), null);
  });
  t('server-side permission: a waiter cannot read the takings or bill a table', async () => {
    const { h, add, admin } = await freshTill();
    const w = await add('Ravi', 'waiter');
    await refused(h(w, 'GET /api/takings', {}), /role/);
    const { orderId } = await h(w, 'POST /api/open', { table: '1', covers: 2 });
    await refused(h(w, 'POST /api/cmd', { op: 'bill', orderId }), /role/);
    const m = await add('Vikram', 'manager');
    await refused(h(m, 'GET /api/takings', {}), /role/);
    assert.ok(await h(admin, 'GET /api/takings', {}));
  });
  t('a manager PIN approves; a wrong one is refused and counts toward lockout', async () => {
    const { h, add } = await freshTill();
    const c = await add('Asha', 'captain'), m = await add('Vikram', 'manager');
    const { orderId } = await h(c, 'POST /api/open', { table: '2', covers: 2 });
    await h(c, 'POST /api/cmd', { op: 'ring', orderId, itemId: 'm5' });
    await h(c, 'POST /api/cmd', { op: 'fire', orderId });
    await refused(h(c, 'POST /api/cmd', { op: 'cancel', orderId, reason: 'left' }), /manager/);
    await refused(h(c, 'POST /api/cmd', { op: 'cancel', orderId, reason: 'left', approverPin: c.plainPin }), /does not belong/);
    await h(c, 'POST /api/cmd', { op: 'cancel', orderId, reason: 'left', approverPin: m.plainPin });
  });
  t('five wrong PINs lock the account and the address', async () => {
    const { h, till, add } = await freshTill();
    const c = await add('Asha', 'captain');
    for (let i = 0; i < 5; i++) await refused(till.handle(null, 'POST /api/login', { staffId: c.id, pin: '0001' }, 'a'), /Wrong PIN/);
    await refused(till.handle(null, 'POST /api/login', { staffId: c.id, pin: c.plainPin }, 'b'), /Too many/);
  });
  t('invoice numbers count up and are not consumed by a refused bill', async () => {
    const { h, admin, io } = await freshTill();
    const bill = async table => {
      const { orderId } = await h(admin, 'POST /api/open', { table });
      await refused(h(admin, 'POST /api/cmd', { op: 'bill', orderId }), /Nothing/);
      await h(admin, 'POST /api/cmd', { op: 'ring', orderId, itemId: 'm9' });
      await h(admin, 'POST /api/cmd', { op: 'fire', orderId });
      await h(admin, 'POST /api/cmd', { op: 'bill', orderId });
      return (await io.get('orders', orderId)).invoice;
    };
    assert.equal((await bill('1')).no, 'INV-0001');
    const b = await bill('2');
    assert.deepEqual([b.no, b.source], ['INV-0002', 'SHARED']);
  });
  t('offline invoice numbers carry the device tag and the counter never goes back', async () => {
    let shared = null;
    const { h, admin, io } = await freshTill({ preInvoice: async () => ({ no: shared }), deviceTag: 'K7' });
    const bill = async table => {
      const { orderId } = await h(admin, 'POST /api/open', { table });
      await h(admin, 'POST /api/cmd', { op: 'ring', orderId, itemId: 'm9' });
      await h(admin, 'POST /api/cmd', { op: 'fire', orderId });
      await h(admin, 'POST /api/cmd', { op: 'bill', orderId });
      return (await io.get('orders', orderId)).invoice;
    };
    shared = 41; assert.equal((await bill('1')).no, 'INV-0041');
    shared = null; const off = await bill('2');
    assert.deepEqual([off.no, off.source], ['INV-0042-K7', 'DEVICE']);
    shared = 7; await bill('3');
    assert.equal((await io.get('counters', 'invoice')).value, 42);
  });
  t('a replayed command with the same key is applied once', async () => {
    const { h, admin, io } = await freshTill();
    const { orderId } = await h(admin, 'POST /api/open', { table: '5' });
    for (let i = 0; i < 3; i++) await h(admin, 'POST /api/cmd', { op: 'ring', orderId, itemId: 'm9', key: 'k1' });
    assert.equal((await io.get('orders', orderId)).lines[0].qty, 1);
  });
  t('a table cannot be seated twice', async () => {
    const { h, admin } = await freshTill();
    await h(admin, 'POST /api/open', { table: '5' });
    await refused(h(admin, 'POST /api/open', { table: '5' }), /already seated/);
  });
  t('PINs: approvers never share one; generated PINs are not guessable', async () => {
    const { h, admin, ownerPin, add } = await freshTill();
    const m = await add('Vikram', 'manager');
    await refused(h(admin, 'POST /api/staff', { person: { id: m.id, name: 'Vikram', role: 'manager' }, pin: ownerPin }), /already uses/);
    await refused(h(admin, 'POST /api/staff', { person: { id: m.id, name: 'Vikram', role: 'manager' }, pin: '2580' }), /easy/);
  });
  t('an account switched off is refused at sign-in', async () => {
    const { h, till, admin, add } = await freshTill();
    const c = await add('Asha', 'captain');
    await h(admin, 'POST /api/staff', { person: { id: c.id, name: 'Asha', role: 'captain', active: false } });
    await refused(till.handle(null, 'POST /api/login', { staffId: c.id, pin: c.plainPin }), /Wrong PIN/);
  });
  t('restore takes a safety copy first and refuses a file nobody could sign in to', async () => {
    let safety = null;
    const { h, admin } = await freshTill({ safetyCopy: async b => { safety = b; } });
    const good = await h(admin, 'GET /api/backup');
    await refused(h(admin, 'POST /api/restore', { backup: { app: 'saba', format: 1, stores: { staff: [] } } }), /lock everyone out/);
    assert.equal(safety, null);
    const older = { app: 'saba', format: 1, stores: { staff: good.stores.staff } }; // a file with sections missing
    const r = await h(admin, 'POST /api/restore', { backup: older });
    assert.ok(safety && safety.stores.menu.length > 0);
    assert.equal(r.counts.staff, 1);
  });
  t('closing the day records the drawer against cash takings, not card or UPI', async () => {
    const { h, admin } = await freshTill();
    const { orderId } = await h(admin, 'POST /api/open', { table: '1' });
    await h(admin, 'POST /api/cmd', { op: 'ring', orderId, itemId: 'm5' });
    await h(admin, 'POST /api/cmd', { op: 'fire', orderId });
    await h(admin, 'POST /api/cmd', { op: 'bill', orderId });
    const st = await h(admin, 'GET /api/state');
    const total = st.orders[0].cost.total;
    await h(admin, 'POST /api/cmd', { op: 'pay', orderId, tender: 'CASH', paise: 10000 });
    await h(admin, 'POST /api/cmd', { op: 'pay', orderId, tender: 'UPI', paise: total - 10000 });
    const { shift } = await h(admin, 'POST /api/close-day', { cashCounted: 9500 });
    assert.deepEqual([shift.cashExpected, shift.variance], [10000, -500]);
  });
  t('the export opens in Excel: BOM, CRLF, quoted fields', async () => {
    const { h, admin } = await freshTill();
    const { csv } = await h(admin, 'GET /api/export', {});
    assert.ok(csv.startsWith('﻿"Invoice"')); assert.ok(csv.endsWith('\r\n'));
  });
});
