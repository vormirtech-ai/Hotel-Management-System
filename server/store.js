// The server till's storage: one SQLite file, one table of JSON records keyed
// (store, id) — the same shape as the shared database, so a new kind of record
// needs no schema change. Provides the `io` the shared handlers expect.
//
// Invariant: a transaction must never await anything but these storage calls.
// node:sqlite is synchronous, so the awaits inside io.tx resolve as microtasks
// and no other request can run in between. An await on anything slower (a
// printer, the network) would let another request's writes land inside this
// transaction; `inTx` makes that mistake throw instead of corrupting a bill.

import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomInt, scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scryptP = promisify(scrypt);
const N = 16384;

export function openStore(dataDir) {
  mkdirSync(join(dataDir, 'backups'), { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'saba.db'));
  db.exec(`pragma journal_mode = wal; pragma synchronous = full;
    create table if not exists records (store text not null, id text not null, body text not null, primary key (store, id));`);
  const q = {
    get: db.prepare('select body from records where store = ? and id = ?'),
    all: db.prepare('select body from records where store = ?'),
    put: db.prepare('insert into records (store, id, body) values (?, ?, ?) on conflict (store, id) do update set body = excluded.body'),
    del: db.prepare('delete from records where store = ? and id = ?'),
  };
  const ops = {
    get: async (s, id) => { const r = q.get.get(s, String(id)); return r ? JSON.parse(r.body) : undefined; },
    all: async s => q.all.all(s).map(r => JSON.parse(r.body)),
    put: async (s, rec) => { q.put.run(s, String(rec.id), JSON.stringify(rec)); },
    del: async (s, id) => { q.del.run(s, String(id)); },
  };
  let inTx = false;
  const tag = randomBytes(2).toString('hex').toUpperCase();

  return {
    ...ops, db,
    async tx(fn) {
      if (inTx) throw new Error('Nested or interleaved transaction: something awaited non-storage work inside io.tx');
      inTx = true; db.exec('begin immediate');
      try { const r = await fn(ops); db.exec('commit'); return r; }
      catch (e) { db.exec('rollback'); throw e; }
      finally { inTx = false; }
    },
    now: () => Date.now(), id: () => randomUUID(), randomInt: n => randomInt(n), deviceTag: tag,
    invoiceSource: 'SHARED', // this till is the only issuer in its building
    async hashPin(pin) {
      const salt = randomBytes(16);
      return `scrypt$${N}$${salt.toString('hex')}$${(await scryptP(pin, salt, 32, { N })).toString('hex')}`;
    },
    async verifyPin(hash, pin) {
      const [alg, n, salt, key] = String(hash).split('$');
      if (alg !== 'scrypt') return false; // a PBKDF2 hash from a browser-till backup cannot be checked here
      const k = await scryptP(pin, Buffer.from(salt, 'hex'), 32, { N: Number(n) });
      return timingSafeEqual(k, Buffer.from(key, 'hex'));
    },
    async safetyCopy(backup) {
      writeFileSync(join(dataDir, 'backups', `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(backup));
    },
    close: () => db.close(),
  };
}
