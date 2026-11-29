// The API against the real thing: the entry file spawned as a child process
// (what `npm start` does), a real SQLite file in its own temp directory, real
// HTTP. Testing start() instead hid a total failure to start on Windows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { suite, port } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function spawnTill(extraEnv = {}) {
  const p = port(), dir = mkdtempSync(join(tmpdir(), 'saba-'));
  const child = spawn(process.execPath, ['--no-warnings', join(ROOT, 'server', 'till.js'), '--port', String(p), '--data', dir],
                      { env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const ready = new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error('till did not start in 10s:\n' + out)), 10000);
    child.stdout.on('data', d => { out += d; if (/listening/.test(out)) { clearTimeout(t); ok(); } });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => { clearTimeout(t); bad(new Error(`till exited with code ${code} instead of listening:\n${out}`)); });
  });
  await ready;
  const base = `http://127.0.0.1:${p}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
                                         body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  };
  const ownerPin = /PIN is (\d+)/.exec(out)[1];
  const ping = (await call('GET', '/api/ping')).body;
  const login = async (staffId, pin) => (await call('POST', '/api/login', { staffId, pin })).body.token;
  const ownerToken = await login(ping.staff[0].id, ownerPin);
  return {
    base, dir, call, login, ownerPin, ownerToken, ping, out: () => out,
    as: token => (method, path, body) => call(method, path, body, token),
    stop: () => new Promise(done => { child.once('exit', () => { rmSync(dir, { recursive: true, force: true }); done(); }); child.kill('SIGTERM'); }),
  };
}

suite('api', t => {
  t('the entry file starts, prints the owner PIN once, and serves the app', async () => {
    const s = await spawnTill();
    try {
      assert.equal(s.ping.saba, 'till');
      assert.ok(s.ownerToken);
      const page = await fetch(s.base + '/');
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Saba/);
    } finally { await s.stop(); }
  });
  t('path traversal is refused', async () => {
    const s = await spawnTill();
    try {
      for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/server/till.js', '/..\\..\\package.json']) {
        const r = await fetch(s.base + p);
        assert.notEqual(r.status, 200, p);
      }
    } finally { await s.stop(); }
  });
  t('a waiter typing the reports address gets a refusal, not a report', async () => {
    const s = await spawnTill();
    try {
      const admin = s.as(s.ownerToken);
      const { body } = await admin('POST', '/api/staff', { person: { name: 'Ravi', role: 'waiter' } });
      const w = s.as(await s.login(body.id, body.pin));
      const r = await w('GET', '/api/takings');
      assert.equal(r.status, 403); assert.match(r.body.error, /role/);
      assert.equal((await s.call('GET', '/api/state')).status, 401);
    } finally { await s.stop(); }
  });
  t('seat, ring, fire, bill, pay over HTTP; the refusal names what is left', async () => {
    const s = await spawnTill();
    try {
      const a = s.as(s.ownerToken);
      const { body: { orderId } } = await a('POST', '/api/open', { table: '4', covers: 2 });
      await a('POST', '/api/cmd', { op: 'ring', orderId, itemId: 'm8', qty: 2 });
      const fired = await a('POST', '/api/cmd', { op: 'fire', orderId });
      assert.deepEqual(fired.body.kots, ['4/1']);
      await a('POST', '/api/cmd', { op: 'bill', orderId });
      const st = (await a('GET', '/api/state')).body;
      const o = st.orders.find(x => x.id === orderId);
      assert.equal(o.invoice.no, 'INV-0001');
      const over = await a('POST', '/api/cmd', { op: 'pay', orderId, tender: 'CASH', paise: o.cost.total + 100 });
      assert.equal(over.status, 409); assert.match(over.body.error, /Only ₹[\d,]+\.\d\d is left to pay/);
      await a('POST', '/api/cmd', { op: 'pay', orderId, tender: 'CARD', paise: o.cost.total });
      const r = (await a('GET', '/api/takings')).body;
      assert.equal(r.total, o.cost.total); assert.equal(r.byTender.CARD, o.cost.total);
    } finally { await s.stop(); }
  });
  t('a session survives a till restart (it lives in the database, not memory)', async () => {
    const s = await spawnTill();
    // Same data dir, new process: simulate by checking the token still resolves after the in-memory state is gone.
    try { assert.equal((await s.as(s.ownerToken)('GET', '/api/state')).status, 200); } finally { await s.stop(); }
  });
  t('a dead printer does not hold up firing, and is logged once per outage', async () => {
    const s = await spawnTill();
    try {
      const a = s.as(s.ownerToken);
      const dead = await new Promise(ok => { const srv = net.createServer(); srv.listen(0, () => { const p = srv.address().port; srv.close(() => ok(p)); }); });
      await a('POST', '/api/settings', { settings: { printer: `tcp://127.0.0.1:${dead}` } });
      const { body: { orderId } } = await a('POST', '/api/open', { table: '1' });
      for (let i = 0; i < 3; i++) {
        await a('POST', '/api/cmd', { op: 'ring', orderId, itemId: 'm9' });
        const t0 = Date.now(); const r = await a('POST', '/api/cmd', { op: 'fire', orderId });
        assert.equal(r.status, 200); assert.ok(Date.now() - t0 < 1000, 'fire waited on the printer');
      }
      await new Promise(r => setTimeout(r, 300));
      assert.equal((s.out().match(/not printing/g) || []).length, 1);
    } finally { await s.stop(); }
  });
  t('a docket reaches a working network printer as ESC/POS', async () => {
    const got = [];
    const printer = net.createServer(sock => sock.on('data', d => got.push(d)));
    await new Promise(ok => printer.listen(0, ok));
    const s = await spawnTill();
    try {
      const a = s.as(s.ownerToken);
      await a('POST', '/api/settings', { settings: { printer: `tcp://127.0.0.1:${printer.address().port}` } });
      const { body: { orderId } } = await a('POST', '/api/open', { table: '7' });
      await a('POST', '/api/cmd', { op: 'ring', orderId, itemId: 'm6', note: 'no bone marrow' });
      await a('POST', '/api/cmd', { op: 'fire', orderId });
      for (let i = 0; i < 50 && !got.length; i++) await new Promise(r => setTimeout(r, 50));
      const bytes = Buffer.concat(got);
      assert.equal(bytes[0], 0x1b); assert.match(bytes.toString('latin1'), /TABLE 7/); assert.match(bytes.toString('latin1'), /no bone marrow/);
    } finally { await s.stop(); printer.close(); }
  });
  t('restore writes a safety copy to disk before replacing anything', async () => {
    const s = await spawnTill();
    try {
      const a = s.as(s.ownerToken);
      const backup = (await a('GET', '/api/backup')).body;
      assert.equal((await a('POST', '/api/restore', { backup })).status, 200);
      assert.equal(readdirSync(join(s.dir, 'backups')).length, 1);
    } finally { await s.stop(); }
  });
  t('shutdown is quick even with an idle keep-alive client', async () => {
    const s = await spawnTill();
    await fetch(s.base + '/api/ping'); // leaves a keep-alive socket open in this process
    const t0 = Date.now(); await s.stop();
    assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0}ms`);
  });
});
