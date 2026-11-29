// The sync loop between this browser till and the shared database: PUSH the
// outbox, then PULL what changed since the cursor. Push first, always — this
// device's own work must be safe before anything can overwrite it.
//
// Invariant: the cursor is the database's clock (updated_at, set by a trigger),
// never this device's. A till with the wrong date cannot skip or hide work.

import { SYNCED } from '../../shared/handlers.js';

// Which way each kind of record moves. This table is the safety argument.
//
//   orders      both ways, MERGED. Every browser device is a till, so the floor
//               must show tables seated elsewhere. But nothing from the cloud
//               may alter what a guest was charged: a bill this device raised is
//               never replaced from the cloud (it is that bill's only writer),
//               and payments are unioned, never dropped.
//   audit       both ways, insert-only: an entry, once written, never changes.
//   attendance  both ways, MERGED: clock-in spells are unioned.
//   shifts      both ways, last write wins (one close per business day).
//   menu, settings, bookings, staff
//               both ways, last write wins by the database's clock; a record
//               this device has not yet pushed wins locally until it is pushed.
//   staff.pin   NEVER. Stripped before push, ignored on pull, refused by a check
//               constraint in the database. A compromised cloud project must not
//               become a way into the till.
//   counters, meta, locks, done, outbox, the connection, who is signed in
//               device-only. If the connection synced, switching sharing off on
//               the office laptop would switch it off at the till.
export const FLOW = {
  orders: 'merge-order', audit: 'insert-only', attendance: 'merge-spells', shifts: 'lww',
  menu: 'lww', settings: 'lww', bookings: 'lww', staff: 'lww',
};
const NEVER = { staff: ['pin'] };
if (SYNCED.some(s => !FLOW[s])) throw new Error('A synced store has no row in FLOW');

export const strip = (kind, rec) => {
  if (!rec || !NEVER[kind]) return rec;
  const c = { ...rec }; for (const f of NEVER[kind]) delete c[f]; return c;
};

const stable = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
export const same = (a, b) => stable(a) === stable(b);

// local: what this device holds (or undefined); incoming: what the cloud says.
// Returns what to store. If it differs from `incoming`, the caller queues it
// back up so the cloud converges; if equal, nothing is queued — or two devices
// ping-pong forever.
export function merge(kind, local, incoming, me) {
  if (kind === 'staff') return { ...incoming, pin: local?.pin ?? null };
  if (!local) return incoming;
  switch (FLOW[kind]) {
    case 'insert-only': return local;
    case 'merge-spells': {
      const byIn = new Map();
      for (const sp of [...local.spells, ...incoming.spells]) { const cur = byIn.get(sp.in); if (!cur || (!cur.out && sp.out)) byIn.set(sp.in, sp); }
      return { ...incoming, spells: [...byIn.values()].sort((a, b) => a.in - b.in) };
    }
    case 'merge-order': {
      const mine = local.invoice && local.device === me;
      return { ...(mine ? local : incoming), payments: unionPayments(local.payments, incoming.payments) };
    }
    default: return incoming;
  }
}
const unionPayments = (a = [], b = []) => {
  const pays = new Map();
  for (const p of [...b, ...a]) { const cur = pays.get(p.id); if (!cur || (!cur.void && p.void)) pays.set(p.id, p); }
  return [...pays.values()].sort((x, y) => x.at - y.at);
};

// On the way UP, an accumulating record is merged with the shared copy first.
// A plain upsert would replace it: device B pushing its clock-in would erase
// the one device A pushed a minute earlier, and if A never came back, it would
// be gone for good.
export const MERGE_UP = ['attendance', 'orders'];
export function mergeUp(kind, local, remote) {
  if (!remote || !local) return local;
  if (kind === 'attendance') return merge('attendance', remote, local);
  if (kind === 'orders') return { ...local, payments: unionPayments(local.payments, remote.payments) };
  return local;
}

// A full page whose last rows share a timestamp is cut before them: they go
// on the next page. Otherwise a batch written in one moment is split and the
// rest is skipped forever. If the WHOLE page shares one timestamp, take it, or
// the cursor never moves.
export function cutPage(rows, limit) {
  if (rows.length < limit) return rows;
  const last = rows[rows.length - 1].updated_at;
  const keep = rows.filter(r => r.updated_at !== last);
  return keep.length ? keep : rows;
}
// shortcut: a write that commits after a later-stamped one can be missed by a
// timestamp cursor; fine for a handful of devices, revisit with a server sequence if many write at once.

export function makeSync({ io, cloudOf, getConn, me, onChange = () => {}, limit = 500 }) {
  const status = { state: 'local', lastSync: null, queued: 0, error: null, running: false };
  let timer = null, fails = 0;

  async function push(c) {
    const entries = await io.outbox();
    for (let i = 0; i < entries.length; i += 200) {
      const chunk = entries.slice(i, i + 200), rows = [];
      const remote = {};
      for (const kind of MERGE_UP) {
        const refs = chunk.filter(e => e.store === kind && !e.deleted).map(e => String(e.ref));
        if (!refs.length) continue;
        const r = await c.rows(kind, refs);
        if (!r.ok) throw Object.assign(new Error(r.message || r.kind), { kind: r.kind });
        for (const row of r.data) if (!row.deleted) remote[`${kind}::${row.ref}`] = row.payload;
      }
      for (const e of chunk) {
        const rec = e.deleted ? null : mergeUp(e.store, await io.get(e.store, e.ref), remote[e.id]);
        rows.push({ kind: e.store, ref: String(e.ref), payload: strip(e.store, rec) || {}, deleted: !rec });
      }
      const r = await c.push(rows);
      if (!r.ok) throw Object.assign(new Error(r.message || r.kind), { kind: r.kind });
      await io.clearSent(chunk); // only after the database accepted them
    }
  }

  async function pull(c) {
    let changed = false;
    for (let page = 0; page < 40; page++) {
      const cursor = (await io.get('meta', 'cursor'))?.value || null;
      const r = await c.pull(cursor, limit);
      if (!r.ok) throw Object.assign(new Error(r.message || r.kind), { kind: r.kind });
      const rows = cutPage(r.data, limit);
      if (!rows.length) break;
      const pending = new Set((await io.outbox()).map(e => e.id));
      const byKind = {};
      for (const row of rows) if (FLOW[row.kind] && !pending.has(`${row.kind}::${row.ref}`)) (byKind[row.kind] ||= []).push(row);
      for (const [kind, list] of Object.entries(byKind)) {
        const locals = new Map((await io.all(kind)).map(x => [String(x.id), x]));
        const puts = [], dels = [], requeue = [];
        for (const row of list) {
          const local = locals.get(row.ref);
          if (row.deleted) { if (!(kind === 'orders' && local?.invoice && local.device === me)) dels.push(row.ref); continue; }
          const incoming = kind === 'staff' ? { ...row.payload } : row.payload;
          const m = merge(kind, local, incoming, me);
          if (local && same(local, m)) { if (!same(strip(kind, m), strip(kind, incoming))) requeue.push(row.ref); continue; }
          puts.push(m);
          if (!same(strip(kind, m), strip(kind, incoming))) requeue.push(row.ref);
        }
        if (puts.length || dels.length || requeue.length) { await io.applyRemote(kind, puts, dels, requeue); changed = true; }
      }
      await io.put('meta', { id: 'cursor', value: rows[rows.length - 1].updated_at });
      if (r.data.length < limit) break;
    }
    return changed;
  }

  async function pass() {
    const conn = getConn();
    status.queued = (await io.outbox()).length;
    if (!conn?.enabled) { status.state = 'local'; return status; }
    status.running = true;
    try {
      const c = cloudOf(conn);
      await push(c);
      const changed = await pull(c);
      await push(c); // merges that came out fuller than what arrived go straight back up
      status.state = 'shared'; status.lastSync = Date.now(); status.error = null; fails = 0;
      if (changed) onChange();
    } catch (e) {
      // A failed pass is recorded and retried with backoff; never thrown at somebody holding a card machine.
      status.error = e.message; fails++;
      console.warn('sync pass failed', e);
    } finally {
      status.running = false;
      status.queued = (await io.outbox()).length;
      onChange('status');
    }
    return status;
  }

  // A pass asked for while one is running waits for it and then runs its own:
  // returning early meant "Sync now" could silently skip work queued a moment ago.
  let current = Promise.resolve();
  const once = () => (current = current.catch(() => {}).then(pass));

  function schedule(seconds) {
    clearTimeout(timer);
    const delay = fails ? Math.min(300, seconds * 2 ** Math.min(fails, 4)) : seconds;
    timer = setTimeout(async () => { await once(); schedule(seconds); }, delay * 1000);
  }
  let kickTimer = null;
  return {
    status, once, start: seconds => { once().then(() => schedule(seconds)); },
    kick: () => { clearTimeout(kickTimer); kickTimer = setTimeout(once, 300); }, // soon after a write, coalescing bursts
    stop: () => clearTimeout(timer),
  };
}
