// The only file that speaks IndexedDB.
//
// Invariants:
// - Every write to a synced store adds its outbox entry IN THE SAME
//   transaction. A bill saved without its reminder to send it exists on this
//   device and nowhere else, and nobody ever finds out.
// - Outbox entries are keyed "<store>::<id>", so five dishes rung while the line
//   is down queue once and go up once, carrying what the table finally says.
// - A transaction's promise resolves on COMMIT, not when the last request
//   returns. Nothing inside one may await anything but its own requests: an
//   awaited fetch does not slow the transaction down, it ends it.

import { STORES, SYNCED } from '../shared/handlers.js';

export const DB_NAME = 'saba';
export const DB_VERSION = 2;
const ALL = [...STORES, 'outbox'];

// Upgrades only ever add what is missing; they never drop a store or a record.
// (Version 1 held only orders, menu, staff and settings.)
export function openDb(name = DB_NAME) {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(name, DB_VERSION); } catch (e) { return reject(e); }
    req.onupgradeneeded = () => {
      for (const s of ALL) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('This browser will not give Saba any storage.'));
    req.onblocked = () => reject(new Error('Saba is open in another tab that is holding the old storage. Close the other tabs and reload.'));
  });
}

const wait = r => new Promise((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });

function opsOn(tx, { queue = true, version } = {}) {
  const os = s => tx.objectStore(s);
  const ops = {
    get: (s, id) => wait(os(s).get(String(id))),
    all: s => wait(os(s).getAll()),
    put: async (s, rec) => {
      await wait(os(s).put(rec));
      if (queue && SYNCED.includes(s)) await wait(os('outbox').put({ id: `${s}::${rec.id}`, store: s, ref: rec.id, v: version() }));
    },
    del: async (s, id) => {
      await wait(os(s).delete(String(id)));
      // A deletion travels as a tombstone, or the next device that has the record sends it straight back.
      if (queue && SYNCED.includes(s)) await wait(os('outbox').put({ id: `${s}::${id}`, store: s, ref: String(id), v: version(), deleted: true }));
    },
  };
  return ops;
}

export function run(db, stores, mode, fn, opts) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result, failed;
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(failed || tx.error || new Error('Storage refused the write.'));
    Promise.resolve().then(() => fn(opsOn(tx, opts))).then(r => { result = r; }, e => { failed = e; try { tx.abort(); } catch { /* already finished */ } });
  });
}

export function makeIdbIo(db, base) {
  let n = 0;
  const version = () => `${Date.now().toString(36)}.${(n++).toString(36)}`;
  return {
    ...base,
    get: (s, id) => run(db, [s], 'readonly', t => t.get(s, id)),
    all: s => run(db, [s], 'readonly', t => t.all(s)),
    put: (s, r) => run(db, [s, 'outbox'], 'readwrite', t => t.put(s, r), { version }),
    del: (s, id) => run(db, [s, 'outbox'], 'readwrite', t => t.del(s, id), { version }),
    tx: fn => run(db, ALL, 'readwrite', fn, { version }),
    // Records arriving from the shared database: one transaction per store (not
    // per record — that froze the screen on a day's catch-up), and no outbox
    // entry, or two devices volley the same record between them forever.
    // `requeue` lists ids whose merge came out fuller than what arrived.
    applyRemote: (store, records, deletes, requeue = []) => run(db, [store, 'outbox'], 'readwrite', async t => {
      for (const r of records) await t.put(store, r);
      for (const id of deletes) await t.del(store, id);
      for (const id of requeue) await t.put('outbox', { id: `${store}::${id}`, store, ref: id, v: version() });
    }, { queue: false, version }),
    outbox: () => run(db, ['outbox'], 'readonly', t => t.all('outbox')),
    // Leave the outbox only once the server has ACCEPTED the entry, and only if
    // it was not edited again while the request was in flight.
    clearSent: sent => run(db, ['outbox'], 'readwrite', async t => {
      for (const e of sent) { const cur = await t.get('outbox', e.id); if (cur && cur.v === e.v) await t.del('outbox', e.id); }
    }, { queue: false, version }),
    wipe: () => run(db, ALL, 'readwrite', async t => { for (const s of ALL) for (const r of await t.all(s)) await t.del(s, r.id); }, { queue: false, version }),
    queueAll: () => run(db, ALL, 'readwrite', async t => {
      for (const s of SYNCED) for (const r of await t.all(s)) await t.put('outbox', { id: `${s}::${r.id}`, store: s, ref: r.id, v: version() });
    }, { queue: false, version }),
    db,
  };
}
