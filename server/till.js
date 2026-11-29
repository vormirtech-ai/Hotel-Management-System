// The server till: a small Node + SQLite server for the restaurant's own
// computer. Every screen in the building is a browser pointed at it; it needs
// the restaurant's wi-fi and nothing else. It does what a server does —
// storage, sessions, broadcast, the printer — and every rule comes from
// app/src/shared, the same code the browser till runs.
//
//   node server/till.js [--port 8080] [--data ./data]
//
// Invariant: start() is what tests call, but the file is what a till runs. The
// bottom of this file decides whether to start, and it must use pathToFileURL —
// gluing 'file://' onto argv[1] never matches on Windows, so the till defined
// everything, started nothing and exited 0.

import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, resolve, sep, extname, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore } from './store.js';
import { print, layoutKot } from './printer.js';
import { makeTill } from '../app/src/shared/handlers.js';
import { ROUTES } from '../app/src/shared/perms.js';
import { cfg } from '../app/src/shared/config.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..', 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.sql': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const OWN_ROUTES = ['GET /api/ping', 'POST /api/login', 'POST /api/logout', 'GET /api/events'];
const sha = s => createHash('sha256').update(s).digest('hex');

export async function start({ port = 8080, dataDir = join(HERE, '..', 'data'), host = '0.0.0.0', log = console } = {}) {
  const io = openStore(dataDir);
  const clients = new Set();
  let version = 0;
  const broadcast = () => { version++; for (const res of clients) res.write(`data: ${version}\n\n`); };

  io.afterCommit = ev => {
    broadcast();
    // Printing is started, not awaited: a dead printer must never hold a request or a transaction.
    if (ev.kots?.length) io.get('settings', 'main').then(s => {
      const c = cfg(s);
      for (const k of ev.kots) print(c.printer, layoutKot(k, c.printerColumns), log);
    }).catch(e => log.error(e));
  };
  const till = makeTill(io);

  // Every route served must be classified in the permission table, and every
  // classified route must be served. Refuse to start otherwise.
  const served = new Set([...OWN_ROUTES, ...till.routes]);
  const unclassified = [...served].filter(r => !ROUTES[r]), unserved = Object.keys(ROUTES).filter(r => !served.has(r));
  if (unclassified.length || unserved.length) throw new Error(`Permission table mismatch: unclassified ${unclassified}, unserved ${unserved}`);

  const first = await till.firstRun();
  if (first) log.log(`\n  First start. The owner's PIN is ${first.pin}\n  Write it down: it is shown this once and cannot be read back.\n  Lost it? Run: node server/recover.js\n`);

  async function userOf(req, url) {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '') || url.searchParams.get('t');
    if (!token) return null;
    const s = await io.get('sessions', sha(token));
    if (!s) return null;
    const u = await io.get('staff', s.staffId);
    return u && u.active !== false ? u : null; // re-checked on every request: a switched-off account loses its powers at once
  }
  const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  };
  const readBody = req => new Promise((ok, bad) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 50e6) { bad(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { bad(new Error('bad json')); } });
    req.on('error', bad);
  });

  async function api(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    const addr = req.socket.remoteAddress;
    if (route === 'GET /api/ping') return send(res, 200, { saba: 'till', restaurant: cfg(await io.get('settings', 'main')).restaurant,
      staff: (await io.all('staff')).filter(s => s.active !== false).map(({ id, name, role }) => ({ id, name, role })) });
    const user = await userOf(req, url);
    if (route === 'POST /api/login') {
      const staff = await till.handle(null, route, await readBody(req), addr);
      const token = randomBytes(24).toString('hex');
      // shortcut: sessions never expire on their own; add an idle expiry if tills are shared beyond staff.
      await io.tx(t => t.put('sessions', { id: sha(token), staffId: staff.id, at: io.now() }));
      return send(res, 200, { token, staff });
    }
    if (route === 'POST /api/logout') {
      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (token) await io.tx(t => t.del('sessions', sha(token)));
      return send(res, 200, { ok: true });
    }
    if (route === 'GET /api/events') {
      if (!user) return send(res, 401, { error: 'Sign in first.' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${version}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    const body = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
    const out = await till.handle(user, route, body, addr);
    if (route === 'GET /api/export') return send(res, 200, out.csv, 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="${out.filename}"` });
    send(res, 200, out);
  }

  async function files(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = resolve(APP, '.' + normalize(rel).replace(/\\/g, '/'));
    if (file !== APP && !file.startsWith(APP + sep)) return send(res, 403, 'no', 'text/plain');
    try {
      if (!(await stat(file)).isFile()) throw new Error();
      send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
    } catch { send(res, 404, 'Not found', 'text/plain'); }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://till');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url); else await files(req, res, url);
    } catch (e) {
      if (e.refusal) return send(res, e.status || 409, { error: e.message, needPin: e.needPin || undefined, needReason: e.needReason || undefined, orderId: e.orderId, focus: e.focus });
      log.error(e);
      if (!res.headersSent) send(res, 500, { error: 'The till hit a problem. Try again; if it repeats, restart the till.' });
    }
  });
  server.keepAliveTimeout = 10000;
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, host, ok); });
  log.log(`Saba till listening on http://localhost:${server.address().port}`);

  return {
    server, io, port: server.address().port,
    // Close quiet keep-alive connections at once and force the rest after a grace
    // period; otherwise closing waited out every idle terminal (once: 70 seconds).
    close: () => new Promise(done => {
      for (const c of clients) c.end();
      server.close(() => { io.close(); done(); });
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 2000).unref();
    }),
  };
}

function arg(name, fallback) { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; }

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // Signal handlers belong here, not in start(): seventy test servers once added
  // four listeners each and tripped MaxListeners.
  const t = await start({ port: Number(arg('port', process.env.SABA_PORT || 8080)), dataDir: resolve(arg('data', process.env.SABA_DATA || join(HERE, '..', 'data'))) });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => t.close().then(() => process.exit(0)));
}
