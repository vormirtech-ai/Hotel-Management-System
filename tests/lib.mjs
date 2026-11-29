// A test runner in forty lines: named suites, sequential tests, a count at the
// end. No install, so `node tests/all.mjs` works on any till with Node on it.
import { randomUUID, randomInt, scryptSync, timingSafeEqual, randomBytes } from 'node:crypto';

const suites = [];
export const suite = (name, fn) => suites.push({ name, fn });

export async function run(filter) {
  let pass = 0, fail = 0;
  for (const s of suites) {
    if (filter && !filter.includes(s.name)) continue;
    const tests = [];
    await s.fn((name, fn) => tests.push({ name, fn }));
    for (const t of tests) {
      try { await t.fn(); pass++; }
      catch (e) { fail++; console.log(`  ✗ ${s.name} › ${t.name}\n    ${String(e.stack || e).split('\n').slice(0, 6).join('\n    ')}`); }
    }
    console.log(`${s.name}: ${tests.length} tests`);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  return fail;
}

// Every suite that needs a port takes it from here. Two suites once picked
// their own "random" ranges and collided one run in fifty as `fetch failed`.
let nextPort = 41000 + (process.pid % 500) * 20;
export const port = () => nextPort++;

// An in-memory io for the shared handlers: Maps, with a transaction that
// rolls back on throw — the same contract SQLite and IndexedDB give.
export function memIo(extra = {}) {
  const data = new Map();
  const store = s => (data.has(s) || data.set(s, new Map()), data.get(s));
  let clock = Date.UTC(2026, 10, 20, 13, 30); // 7pm IST
  const ops = {
    get: async (s, id) => structuredClone(store(s).get(id)),
    all: async s => [...store(s).values()].map(v => structuredClone(v)),
    put: async (s, r) => { store(s).set(r.id, structuredClone(r)); },
    del: async (s, id) => { store(s).delete(id); },
  };
  return {
    ...ops, data,
    async tx(fn) {
      const snap = new Map([...data].map(([k, v]) => [k, new Map(v)]));
      try { return await fn(ops); } catch (e) { data.clear(); for (const [k, v] of snap) data.set(k, v); throw e; }
    },
    now: () => clock, tick: ms => { clock += ms; }, setNow: t => { clock = t; },
    id: () => randomUUID(), randomInt: n => randomInt(n), deviceTag: 'T1',
    hashPin: async pin => { const salt = randomBytes(8); return `scrypt$${salt.toString('hex')}$${scryptSync(pin, salt, 32, { N: 1024 }).toString('hex')}`; },
    verifyPin: async (h, pin) => { const [, s, k] = h.split('$'); return timingSafeEqual(scryptSync(pin, Buffer.from(s, 'hex'), 32, { N: 1024 }), Buffer.from(k, 'hex')); },
    safetyCopy: async () => {},
    ...extra,
  };
}

export async function refused(p, re) {
  try { await p; } catch (e) { if (!e.refusal) throw e; if (re && !re.test(e.message)) throw new Error(`refused with "${e.message}", expected ${re}`); return e; }
  throw new Error(`expected a refusal${re ? ' matching ' + re : ''}, but it was allowed`);
}
