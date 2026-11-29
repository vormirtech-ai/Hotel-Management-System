// The till's request handlers, shared by both tills. The Node server feeds them
// SQLite; the browser till feeds them IndexedDB. They never touch storage,
// clocks, crypto or the network themselves — everything arrives through `io`:
//
//   io.get(store,id) io.all(store) io.put(store,rec) io.del(store,id)
//   io.tx(async t => …)     one atomic transaction; t has get/all/put/del
//   io.now() io.id() io.randomInt(n) io.hashPin(pin) io.verifyPin(hash,pin)
//   io.preInvoice()         optional: network work BEFORE the transaction opens
//   io.afterCommit(event)   optional: print, broadcast — never awaited by the guest
//
// Invariant: anything that awaits something other than storage (PIN hashing,
// the invoice RPC) happens before io.tx() opens. An IndexedDB transaction that
// awaits a fetch is not slowed down, it is ended, and every later write is lost.

import { apply, openOrder, takings, businessDay, costOrder, Refusal, lineName, livePayments, spellMs } from './order.js';
import { canSee, can, OPS, ROUTES, screensOf } from './perms.js';
import { cfg, INVOICE_PREFIX } from './config.js';
import { STARTER_CARTE } from './carte.js';
import { fmt } from './money.js';

export const SYNCED = ['orders', 'menu', 'staff', 'settings', 'bookings', 'attendance', 'audit', 'shifts'];
export const LOCAL = ['counters', 'meta', 'locks', 'done'];
export const STORES = [...SYNCED, ...LOCAL];
export const BACKUP_FORMAT = 1;

const refuse = (msg, extra) => { throw new Refusal(msg, extra); };
const forbid = () => refuse("Your role can't open that.", { status: 403 });
export const publicStaff = s => ({ id: s.id, name: s.name, role: s.role, active: s.active !== false, hasPin: !!s.pin });

// Guessable PINs are refused: runs, repeats, years and a few favourites.
export function weakPin(pin) {
  if (!/^\d{4,8}$/.test(pin)) return 'A PIN is 4 to 8 digits.';
  const d = [...pin].map(Number), steps = new Set(d.slice(1).map((x, i) => (x - d[i] + 10) % 10));
  if (steps.size === 1 && [0, 1, 9].includes([...steps][0])) return 'That PIN is too easy to guess.';
  if (pin.length === 4 && /^(19|20)\d\d$/.test(pin)) return 'A year is too easy to guess.';
  if (['1212', '6969', '1122', '2580', '0852', '1004', '7777', '0007'].includes(pin)) return 'That PIN is too easy to guess.';
  if (pin.length === 4 && /^(\d\d)\1$/.test(pin)) return 'That PIN is too easy to guess.';
  return null;
}
const isApprover = s => can(s.role, 'void') || can(s.role, 'discount') || can(s.role, 'move');

export function makeTill(io) {
  const settingsOf = async (t = io) => cfg(await t.get('settings', 'main'));
  const menuOf = async (t = io) => Object.fromEntries((await t.all('menu')).map(m => [m.id, m]));

  // --- PINs ----------------------------------------------------------------
  async function lockCheck(keys) {
    const now = io.now();
    for (const k of keys) {
      const l = await io.get('locks', k);
      if (l && l.until > now) refuse(`Too many wrong PINs. Try again in ${Math.ceil((l.until - now) / 60000)} minutes.`, { status: 429 });
    }
  }
  async function lockRecord(keys, ok) {
    const s = await settingsOf(), now = io.now();
    await io.tx(async t => {
      for (const k of keys) {
        if (ok) { await t.del('locks', k); continue; }
        const l = (await t.get('locks', k)) || { id: k, fails: 0, until: 0 };
        l.fails++; if (l.fails >= s.pinAttempts) { l.until = now + s.pinLockMinutes * 60000; l.fails = 0; }
        await t.put('locks', l);
      }
    });
  }
  // Approvals are taken on the PIN alone, so it must identify exactly one approver.
  async function findApprover(pin, addr) {
    const keys = [`addr:${addr || 'local'}`];
    await lockCheck(keys);
    for (const s of await io.all('staff'))
      if (s.active !== false && s.pin && isApprover(s) && await io.verifyPin(s.pin, String(pin))) { await lockRecord(keys, true); return s; }
    await lockRecord(keys, false);
    refuse('That PIN does not belong to a manager.', { needPin: true });
  }
  async function checkPinFree(pin, person) {
    const w = weakPin(pin); if (w) refuse(w);
    for (const s of await io.all('staff')) {
      if (s.id === person.id || !s.pin || (!isApprover(s) && !isApprover(person))) continue;
      if (await io.verifyPin(s.pin, pin)) refuse('Somebody who can approve already uses that PIN. Choose another.');
    }
  }
  async function newPin(person) {
    for (;;) {
      const pin = String(io.randomInt(10000)).padStart(4, '0');
      try { await checkPinFree(pin, person); return pin; } catch { /* drew a weak or taken one; draw again */ }
    }
  }

  // A device is new only if every store is empty. "No staff and no settings" alone
  // is what a browser reclaiming half its storage looks like, and would be seeded over.
  async function isFresh() {
    for (const s of [...SYNCED, 'counters', 'done']) if ((await io.all(s)).length) return false;
    return !(await io.get('meta', 'seeded')); // the device tag and sync cursor in meta do not count as a restaurant
  }
  async function firstRun(ownerName = 'Owner') {
    if (!(await isFresh())) return null;
    const owner = { id: io.id(), name: ownerName, role: 'admin', active: true, pin: null };
    const pin = await newPin(owner);
    owner.pin = await io.hashPin(pin);
    await io.tx(async t => {
      await t.put('staff', owner);
      await t.put('settings', { id: 'main', ...cfg({}) });
      for (const m of STARTER_CARTE) await t.put('menu', { ...m });
      await t.put('meta', { id: 'seeded', at: io.now() });
    });
    return { owner: publicStaff(owner), pin };
  }

  // --- state ---------------------------------------------------------------
  async function state(user) {
    const s = await settingsOf(), now = io.now(), today = businessDay(now, s);
    const orders = (await io.all('orders')).filter(o => o.status === 'OPEN' || o.status === 'BILLED' ||
      businessDay(o.settledAt || o.openedAt, s) === today);
    const staff = (await io.all('staff')).map(publicStaff);
    const att = await io.get('attendance', user.id);
    return {
      me: { ...publicStaff(user), screens: screensOf(user.role), approver: isApprover(user) },
      settings: s, today, now,
      menu: (await io.all('menu')).filter(m => !m.archived)
        .sort((a, b) => s.courses.indexOf(a.course) - s.courses.indexOf(b.course) || a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name)),
      orders: orders.map(o => ({ ...o, cost: costOrder(o, s) })),
      staff: staff.filter(x => x.active).map(({ id, name, role }) => ({ id, name, role })),
      bookings: canSee(user.role, 'book') ? (await io.all('bookings')).filter(b => b.at >= now - 6 * 3600000 || b.status === 'BOOKED') : [],
      clockedIn: !!(att && att.spells.some(sp => !sp.out)),
      myHoursToday: att ? spellMs(att.spells.filter(sp => businessDay(sp.in, s) === today), now) : 0,
    };
  }

  // --- order commands ------------------------------------------------------
  async function cmd(user, b, addr) {
    const screen = OPS[b.op] || refuse('Unknown command.');
    if (!canSee(user.role, screen)) forbid();
    if (b.key) { const done = await io.get('done', b.key); if (done) return done.result; } // replayed after a dropped line
    const approver = b.approverPin ? await findApprover(b.approverPin, addr) : null;
    const first = (await io.get('orders', b.orderId)) || refuse('That table is no longer open.');
    const pre = b.op === 'bill' && !first.invoice && io.preInvoice ? await io.preInvoice() : null;
    let res;
    await io.tx(async t => {
      const order = (await t.get('orders', b.orderId)) || refuse('That table is no longer open.');
      const other = b.op === 'move' ? await t.get('orders', b.toOrderId) : null;
      const settings = await settingsOf(t);
      const ctx = { menu: await menuOf(t), settings, user, approver, now: io.now(), id: io.id, other };
      if (b.op === 'bill' && !order.invoice) ctx.invoice = await nextInvoice(t, pre);
      res = apply(order, b, ctx);
      await t.put('orders', res.order);
      if (res.other) await t.put('orders', res.other);
      for (const a of res.audit) await t.put('audit', a);
      if (b.key) await t.put('done', { id: b.key, at: io.now(), result: { ok: true, orderId: res.order.id } });
    });
    io.afterCommit?.({ kind: 'cmd', op: b.op, order: res.order, kots: res.kots });
    return { ok: true, orderId: res.order.id, kots: res.kots.map(k => k.no), line: res.line?.id };
  }

  // The number itself: from the shared database if `pre` got one, otherwise the
  // local counter with this device's tag. The local counter never moves backwards.
  async function nextInvoice(t, pre) {
    const c = (await t.get('counters', 'invoice')) || { id: 'invoice', value: 0 };
    let n, source, no;
    if (pre && pre.no) { n = pre.no; source = pre.source || 'SHARED'; no = INVOICE_PREFIX + String(n).padStart(4, '0'); }
    else { n = c.value + 1; source = pre ? 'DEVICE' : (io.invoiceSource || 'SHARED');
           no = INVOICE_PREFIX + String(n).padStart(4, '0') + (source === 'DEVICE' ? '-' + io.deviceTag : ''); }
    await t.put('counters', { id: 'invoice', value: Math.max(c.value, n) });
    return { no, source, at: io.now() };
  }

  async function open(user, b) {
    const s = await settingsOf();
    if (!s.tables.includes(String(b.table))) refuse('That table is not on the floor plan.');
    let order;
    await io.tx(async t => {
      const seated = (await t.all('orders')).find(o => o.table === String(b.table) && (o.status === 'OPEN' || o.status === 'BILLED'));
      if (seated) refuse(`Table ${b.table} is already seated.`, { orderId: seated.id });
      order = openOrder({ id: io.id(), table: b.table, covers: b.covers, now: io.now(), user, device: io.deviceTag, bookingId: b.bookingId });
      await t.put('orders', order);
      if (b.bookingId) { const bk = await t.get('bookings', b.bookingId); if (bk) await t.put('bookings', { ...bk, status: 'SEATED', table: order.table }); }
    });
    io.afterCommit?.({ kind: 'open', order });
    return { ok: true, orderId: order.id };
  }

  // --- menu, bookings, staff, settings --------------------------------------
  async function saveMenu(user, b) {
    const s = await settingsOf(), m = b.item || {};
    const name = String(m.name || '').trim() || refuse('Give the dish a name.');
    if (!Number.isSafeInteger(m.pricePaise) || m.pricePaise <= 0) refuse('Enter a price.');
    if (m.halfPricePaise != null && (!Number.isSafeInteger(m.halfPricePaise) || m.halfPricePaise <= 0 || m.halfPricePaise >= m.pricePaise))
      refuse('A half price is above zero and below the full price.');
    if (!s.stations.includes(m.station)) refuse('Pick the station that cooks it.');
    if (!s.courses.includes(m.course)) refuse('Pick its course.');
    const mods = (m.mods || []).map(x => ({ name: String(x.name).trim(), paise: x.paise | 0 })).filter(x => x.name);
    const item = { id: m.id || io.id(), name, cat: String(m.cat || m.course).trim(), course: m.course, station: m.station,
                   pricePaise: m.pricePaise, halfPricePaise: m.halfPricePaise ?? null, mods, out: !!m.out, archived: !!m.archived };
    await io.tx(t => t.put('menu', item));
    io.afterCommit?.({ kind: 'menu' });
    return { ok: true, id: item.id };
  }
  async function saveBooking(user, b) {
    const k = b.booking || {};
    const name = String(k.name || '').trim() || refuse('Whose booking is it?');
    if (!Number.isSafeInteger(k.at)) refuse('Pick a date and time.');
    const prev = k.id ? await io.get('bookings', k.id) : null;
    const rec = { id: k.id || io.id(), name, phone: String(k.phone || '').slice(0, 20), covers: Math.max(1, k.covers | 0 || 2),
                  at: k.at, table: k.table || null, note: String(k.note || '').slice(0, 200),
                  status: ['BOOKED', 'SEATED', 'CANCELLED', 'NO-SHOW'].includes(k.status) ? k.status : 'BOOKED',
                  by: prev?.by || user.name, updatedAt: io.now() };
    await io.tx(t => t.put('bookings', rec));
    io.afterCommit?.({ kind: 'book' });
    return { ok: true, id: rec.id };
  }
  async function clock(user) {
    let rec;
    await io.tx(async t => {
      rec = (await t.get('attendance', user.id)) || { id: user.id, name: user.name, spells: [] };
      const openSpell = rec.spells.find(sp => !sp.out);
      if (openSpell) openSpell.out = io.now(); else rec.spells.push({ in: io.now(), out: null });
      await t.put('attendance', rec);
    });
    return { ok: true, clockedIn: rec.spells.some(sp => !sp.out) };
  }
  async function roster(user, q) {
    const s = await settingsOf(), now = io.now(), day = q.day || businessDay(now, s);
    const att = Object.fromEntries((await io.all('attendance')).map(a => [a.id, a]));
    return { day, staff: (await io.all('staff')).map(st => {
      const spells = (att[st.id]?.spells || []).filter(sp => businessDay(sp.in, s) === day);
      return { ...publicStaff(st), spells, ms: spellMs(spells, now) };
    }) };
  }
  async function saveStaff(user, b) {
    const p = b.person || {};
    const name = String(p.name || '').trim() || refuse('Give them a name.');
    if (!['admin', 'manager', 'captain', 'waiter', 'kitchen'].includes(p.role)) refuse('Pick a role.');
    const prev = p.id ? await io.get('staff', p.id) : null;
    const rec = { ...(prev || { id: io.id(), pin: null }), name, role: p.role, active: p.active !== false };
    if (prev?.id === user.id && (rec.role !== 'admin' || !rec.active)) refuse('You cannot remove your own owner access.');
    let pin = null;
    if (b.pin) { await checkPinFree(String(b.pin), rec); pin = String(b.pin); }
    else if (!prev || b.resetPin || (prev && isApprover(rec) && !isApprover(prev))) pin = await newPin(rec);
    if (pin) rec.pin = await io.hashPin(pin);
    await io.tx(t => t.put('staff', rec));
    return { ok: true, id: rec.id, pin }; // shown once; nobody can read it back
  }
  async function saveSettings(user, b) {
    const cur = await settingsOf(), p = { ...cur, ...(b.settings || {}), id: 'main' };
    const bp = x => Number.isSafeInteger(x) && x >= 0 && x <= 10000;
    if (![p.serviceChargeBp, p.cgstBp, p.sgstBp, p.discountApprovalBp].every(bp)) refuse('Rates are between 0% and 100%.');
    for (const k of ['tenders', 'tables', 'stations', 'courses']) {
      p[k] = [...new Set((p[k] || []).map(x => String(x).trim()).filter(Boolean))];
      if (!p[k].length) refuse(`Keep at least one entry in ${k}.`);
    }
    p.tenders = p.tenders.map(x => x.toUpperCase());
    await io.tx(t => t.put('settings', p));
    io.afterCommit?.({ kind: 'settings' });
    return { ok: true };
  }

  // --- the owner's pages ----------------------------------------------------
  async function report(q) {
    const s = await settingsOf(), day = q.day || businessDay(io.now(), s);
    const r = takings(await io.all('orders'), day, s);
    r.shift = await io.get('shifts', day) || null;
    return r;
  }
  async function closeDay(user, b) {
    const r = await report(b);
    if (!Number.isSafeInteger(b.cashCounted) || b.cashCounted < 0) refuse('Count the cash drawer and enter the amount.');
    if (r.open) refuse(`${r.open} table${r.open > 1 ? 's are' : ' is'} still open today. Settle or cancel them first.`);
    const shift = { id: r.day, cashExpected: r.byTender.CASH || 0, cashCounted: b.cashCounted,
                    variance: b.cashCounted - (r.byTender.CASH || 0), total: r.total, by: user.name, at: io.now() };
    await io.tx(async t => {
      await t.put('shifts', shift);
      await t.put('audit', { id: io.id(), at: io.now(), actor: user.name, op: 'close-day', orderId: null, table: null,
                             amount: shift.cashCounted, reason: '', approver: null, detail: `${r.day} variance ${fmt(shift.variance)}` });
    });
    return { ok: true, shift };
  }
  async function auditLog(q) {
    const s = await settingsOf(), day = q.day || businessDay(io.now(), s);
    return { day, entries: (await io.all('audit')).filter(a => businessDay(a.at, s) === day).sort((a, b) => a.at - b.at) };
  }
  // CSV that Excel opens: a BOM so ₹ and names survive, CRLF, every field quoted.
  async function exportCsv(q) {
    const s = await settingsOf(), from = q.from || '0000', to = q.to || '9999';
    const rows = [['Invoice', 'Source', 'Business day', 'Table', 'Covers', 'Status', 'Food', 'Comps', 'Discount', 'Service',
                   'CGST', 'SGST', 'Total', 'Paid', 'Tenders', 'Void reason']];
    for (const o of await io.all('orders')) {
      const day = businessDay(o.settledAt || o.openedAt, s);
      if (day < from || day > to || o.status === 'OPEN') continue;
      const c = costOrder(o, s);
      rows.push([o.invoice?.no || '', o.invoice?.source || '', day, o.table, o.covers, o.status, ...[c.food, c.comps, c.discount,
                 c.service, c.cgst, c.sgst, c.total, c.paid].map(fmt), livePayments(o).map(p => `${p.tender} ${fmt(p.paise)}`).join('; '),
                 o.voidReason || '']);
    }
    const csv = '﻿' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n') + '\r\n';
    return { csv, filename: `saba-bills-${from === '0000' ? 'all' : from}.csv` };
  }
  async function backup() {
    const stores = {};
    for (const s of [...SYNCED, 'counters']) stores[s] = await io.all(s);
    return { app: 'saba', format: BACKUP_FORMAT, at: io.now(), stores };
  }
  // Older or partial files restore with the missing sections empty. The caller
  // must have saved a safety copy (io.safetyCopy) before this runs.
  async function restore(user, b) {
    const f = b.backup;
    if (!f || f.app !== 'saba' || !f.stores) refuse('That is not a Saba backup file.');
    if (f.format > BACKUP_FORMAT) refuse('That backup was made by a newer Saba. Update this till first.');
    if (!(f.stores.staff || []).some(s => s.role === 'admin' && s.active !== false && s.pin))
      refuse('That backup has no owner who could sign in, so restoring it would lock everyone out.');
    const safety = await backup();
    await io.safetyCopy(safety);
    await io.tx(async t => {
      for (const s of [...SYNCED, 'counters']) {
        for (const r of await t.all(s)) await t.del(s, r.id);
        for (const r of f.stores[s] || []) await t.put(s, r);
      }
    });
    io.afterCommit?.({ kind: 'restore' });
    return { ok: true, counts: Object.fromEntries(Object.entries(f.stores).map(([k, v]) => [k, v.length])) };
  }

  async function login(b, addr) {
    const keys = [`acct:${b.staffId}`, `addr:${addr || 'local'}`];
    await lockCheck(keys);
    const s = await io.get('staff', b.staffId);
    const ok = !!(s && s.active !== false && s.pin && await io.verifyPin(s.pin, String(b.pin || '')));
    await lockRecord(keys, ok);
    if (!ok) refuse('Wrong PIN.', { status: 401 });
    return publicStaff(s);
  }

  // One entry point for both tills. `user` is the full staff record, already
  // re-read from storage by the caller, so an account switched off since it
  // signed in does not keep its old powers.
  const H = {
    'POST /api/cmd': (u, b, a) => cmd(u, b, a),
    'POST /api/open': (u, b) => open(u, b),
    'GET /api/state': u => state(u),
    'POST /api/menu': saveMenu, 'POST /api/book': saveBooking, 'POST /api/clock': u => clock(u),
    'GET /api/roster': roster, 'POST /api/staff': saveStaff, 'POST /api/settings': saveSettings,
    'GET /api/takings': (u, q) => report(q), 'POST /api/close-day': closeDay, 'GET /api/audit': (u, q) => auditLog(q),
    'GET /api/export': (u, q) => exportCsv(q), 'GET /api/backup': () => backup(), 'POST /api/restore': restore,
  };
  for (const r of Object.keys(H)) if (!ROUTES[r]) throw new Error(`Route ${r} is not in the permission table`);

  async function handle(user, route, body = {}, addr) {
    const need = ROUTES[route] || refuse('No such page.', { status: 404 });
    if (route === 'POST /api/login') return login(body, addr);
    if (!user) refuse('Sign in first.', { status: 401 });
    if (!canSee(user.role, need)) forbid();
    return (H[route] || refuse('No such page.', { status: 404 }))(user, body, addr);
  }
  return { handle, firstRun, isFresh, routes: Object.keys(H).concat('POST /api/login'), newPin, checkPinFree };
}

export { lineName };
