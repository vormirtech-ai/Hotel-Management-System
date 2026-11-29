// The browser till: the same handlers the server runs, against IndexedDB, with
// the shared database (if connected) behind a sync loop. This is what the
// static build on GitHub Pages runs. Each browser is a till of its own.
//
// Invariant: network work (the invoice RPC) happens in io.preInvoice, before
// the storage transaction opens. Never inside it.

import { openDb, makeIdbIo } from '../../db/idb.js';
import { makeTill, publicStaff, SYNCED } from '../../shared/handlers.js';
import { cloud } from './cloud.js';
import { makeSync } from './sync.js';
import { cfg } from '../../shared/config.js';

const CONN_KEY = 'saba.conn';      // device-only: never synced
const SESSION_KEY = 'saba.session.local';
const ITER = 100000;
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));

async function pbkdf2(pin, salt, iter) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, k, 256));
}
const ls = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked: stays for this tab */ } },
};
export const download = (name, text, type = 'application/json') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

export async function startLocalTill({ onChange, fetchImpl } = {}) {
  const db = await openDb(); // throws when the browser gives no storage; the caller says so plainly
  const raw = makeIdbIo(db, {});
  let tag = (await raw.get('meta', 'device'))?.tag;
  if (!tag) {
    tag = Array.from(crypto.getRandomValues(new Uint8Array(2)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    await raw.put('meta', { id: 'device', tag });
  }
  const getConn = () => ls.get(CONN_KEY);
  const cloudOf = c => cloud(c, fetchImpl);
  let sync;
  const io = makeIdbIo(db, {
    now: () => Date.now(),
    id: () => crypto.randomUUID ? crypto.randomUUID() : tag + Date.now().toString(36) + Math.random().toString(36).slice(2),
    randomInt: n => crypto.getRandomValues(new Uint32Array(1))[0] % n,
    deviceTag: tag,
    async hashPin(pin) { const salt = crypto.getRandomValues(new Uint8Array(16)); return `pbkdf2$${ITER}$${hex(salt)}$${await pbkdf2(pin, salt, ITER)}`; },
    async verifyPin(h, pin) { const [alg, it, salt, key] = String(h).split('$'); return alg === 'pbkdf2' && (await pbkdf2(pin, unhex(salt), Number(it))) === key; },
    async preInvoice() {
      const c = getConn();
      return { no: c?.enabled ? await cloudOf(c).nextNo() : null }; // null -> the device counter, tagged
    },
    async safetyCopy(b) { download(`saba-safety-copy-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`, JSON.stringify(b)); },
    afterCommit: () => { onChange?.(); sync?.kick(); },
  });
  const till = makeTill(io);
  sync = makeSync({ io, cloudOf, getConn, me: tag, onChange: what => onChange?.(what) });

  async function me() {
    const id = ls.get(SESSION_KEY);
    const u = id && await io.get('staff', id);
    return u && u.active !== false && u.pin ? u : null; // re-checked: a switched-off account does not come back
  }

  async function call(route, body = {}) {
    try {
      if (route === 'POST /api/login') { const s = await till.handle(null, route, body, 'local'); ls.set(SESSION_KEY, s.id); return { status: 200, body: { staff: s } }; }
      if (route === 'POST /api/logout') { ls.set(SESSION_KEY, null); return { status: 200, body: { ok: true } }; }
      return { status: 200, body: await till.handle(await me(), route, body, 'local') };
    } catch (e) {
      if (e.refusal) return { status: e.status || 409, body: { error: e.message, needPin: e.needPin, needReason: e.needReason, orderId: e.orderId, focus: e.focus } };
      console.error(e);
      return { status: 500, body: { error: 'Something went wrong saving that. Nothing was half-saved; try again.' } };
    }
  }

  // Sign-in candidates. Staff whose PIN was set on another device have none
  // here: PINs never leave the device they were set on.
  async function roster() {
    return (await io.all('staff')).filter(s => s.active !== false).map(publicStaff);
  }
  // A device that joined a restaurant has its staff but none of their PINs. The
  // owner sets a PIN for themselves here, once; it lets them set everyone else's.
  async function claimOwner(staffId) {
    const staff = await io.all('staff');
    if (staff.some(s => s.pin)) throw new Error('Somebody on this device already has a PIN. Sign in as the owner instead.');
    const owner = staff.find(s => s.id === staffId && s.role === 'admin' && s.active !== false);
    if (!owner) throw new Error('Only an owner can be set up this way.');
    const pin = await till.newPin(owner);
    await io.put('staff', { ...owner, pin: await io.hashPin(pin) }); // the pin field is stripped before any push
    return pin;
  }

  async function counts() {
    let n = 0; for (const s of SYNCED) n += (await io.all(s)).length; return n;
  }

  // Connecting: FOUNDED (the database is empty — this device's restaurant goes
  // up) or JOINED (it already holds a restaurant — local records are replaced,
  // which the caller must confirm, with a backup, before calling adopt()).
  async function connect(conn) {
    const c = cloudOf(conn), t = await c.test();
    if (!t.ok) return t;
    const remote = await c.count();
    if (!remote.ok) return remote;
    if (remote.n === 0) {
      await io.queueAll();
      ls.set(CONN_KEY, { ...conn, enabled: true, mode: 'FOUNDED' });
      await sync.once();
      return { ok: true, mode: 'FOUNDED' };
    }
    return { ok: true, needsConfirm: true, remote: remote.n, local: await counts() };
  }
  async function adopt(conn) {
    await raw.wipe();
    await raw.put('meta', { id: 'device', tag });
    ls.set(CONN_KEY, { ...conn, enabled: true, mode: 'JOINED' });
    ls.set(SESSION_KEY, null);
    ls.set('saba.firstPin', null); // that owner was this device's own, and is gone
    await sync.once();
    onChange?.();
    return { ok: true, mode: 'JOINED' };
  }
  const disconnect = () => { const c = getConn(); if (c) ls.set(CONN_KEY, { ...c, enabled: false }); sync.once(); };

  await till.firstRun().then(r => { if (r) ls.set('saba.firstPin', r); });
  sync.start(cfg(await io.get('settings', 'main')).syncSeconds);
  // A tablet that wakes up catches up at once rather than at the next tick.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync.kick(); });
  addEventListener('online', () => sync.kick());

  return { mode: 'browser', call, me, roster, claimOwner, connect, adopt, disconnect, getConn, sync, io, till,
           // Kept until the owner says it is written down: a lost first PIN on a browser till has no recovery command.
           deviceTag: tag, firstPin: () => ls.get('saba.firstPin'), ackFirstPin: () => ls.set('saba.firstPin', null) };
}
