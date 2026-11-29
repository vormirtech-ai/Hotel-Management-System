// What only exists in a browser, tested in one: IndexedDB, the outbox, the
// sync loop against a mock PostgREST, the parity of the two tills, and the
// layout on a phone. Uses the Chromium that Playwright finds on this machine;
// without it, the suite says so and does not pretend.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { suite, port } from './lib.mjs';
import { serve } from '../serve.js';
import { mockPostgrest } from './mock-postgrest.mjs';
import { spawnTill } from './api.test.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* reported below */ }

async function site() {
  const p = port(), srv = serve(p);
  await new Promise(ok => srv.once('listening', ok));
  return { url: `http://localhost:${p}/`, close: () => new Promise(ok => { srv.closeAllConnections(); srv.close(ok); }) };
}

async function device(browser, url, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(url);
  return { ctx, page };
}
const ok = page => page.click('dialog[open] button.primary, dialog[open] button.danger');
async function firstSignIn(page) {
  await page.waitForSelector('dialog[open] .bigpin');
  const pin = (await page.textContent('dialog[open] .bigpin')).trim();
  await ok(page);
  await signIn(page, 'Owner', pin);
  return pin;
}
async function signIn(page, name, pin) {
  await page.click(`.person:has-text("${name}")`);
  await page.fill('dialog[open] input[name=pin]', pin); await ok(page);
  await page.waitForSelector('header.top');
}
async function seat(page, table, covers = 2) {
  await page.goto(page.url().split('#')[0] + '#/floor');
  await page.click(`[data-table="${table}"]`);
  await page.fill('dialog[open] input[name=covers]', String(covers)); await ok(page);
  await page.waitForSelector('.carte');
}
const ring = async (page, dish) => { await page.click(`[data-dish="${dish}"]`); await page.waitForTimeout(120); };
const goTo = async (page, hash) => { await page.goto(page.url().split('#')[0] + hash); await page.waitForTimeout(150); };
// Read a store straight out of IndexedDB, as the browser holds it.
const idb = (page, store) => page.evaluate(s => new Promise((res, rej) => {
  const r = indexedDB.open('saba');
  r.onsuccess = () => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => { res(q.result); r.result.close(); }; q.onerror = rej; };
  r.onerror = rej;
}), store);
const syncNow = page => page.evaluate(() => window.__saba.sync.once());

suite('browser', async t => {
  if (!chromium) { console.log('  browser: Playwright is not installed here — the browser checks were NOT run'); return; }
  let browser, web;
  t('(start the browser)', async () => { browser = await chromium.launch(); web = await site(); });

  t('a seated table is still there after the tab is closed and reopened', async () => {
    const { ctx, page } = await device(browser, web.url);
    await firstSignIn(page);
    await seat(page, '4'); await ring(page, 'Galouti kebab');
    await page.close();
    const again = await ctx.newPage();
    await again.goto(web.url + '#/floor');
    await again.waitForSelector('[data-table="4"].open');
    assert.deepEqual(again.errors || [], []);
    await ctx.close();
  });

  t('every kind of record survives a reload, not just the orders', async () => {
    const { ctx, page } = await device(browser, web.url);
    await firstSignIn(page);
    await goTo(page, '#/menu'); await page.click('[aria-label="86 Shahi tukda"]'); await page.waitForTimeout(150);
    await goTo(page, '#/hours'); await page.click('button:has-text("Clock in")'); await page.waitForTimeout(150);
    await goTo(page, '#/book'); await page.click('button:has-text("New booking")');
    await page.fill('dialog[open] input[name=name]', 'Mehta'); await ok(page); await page.waitForTimeout(150);
    await goTo(page, '#/staff'); await page.click('button:has-text("Add someone")');
    await page.fill('dialog[open] input[name=name]', 'Ravi'); await ok(page); await ok(page); await page.waitForTimeout(150);
    await goTo(page, '#/setup'); await page.fill('input[name=restaurant]', 'Saba Juhu'); await page.click('button:has-text("Save settings")'); await page.waitForTimeout(200);
    await page.reload(); await page.waitForSelector('header.top');
    assert.equal((await idb(page, 'menu')).find(m => m.name === 'Shahi tukda').out, true);
    assert.equal((await idb(page, 'attendance'))[0].spells.length, 1);
    assert.equal((await idb(page, 'bookings'))[0].name, 'Mehta');
    assert.ok((await idb(page, 'staff')).some(s => s.name === 'Ravi'));
    assert.match(await page.textContent('.brand'), /Saba Juhu/);
    await ctx.close();
  });

  t('an older storage layout upgrades with every record kept, and is not seeded over', async () => {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(web.url + 'favicon.png'); // same origin, app not started
    await page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open('saba', 1); // version 1: orders, menu, staff, settings only
      r.onupgradeneeded = () => { for (const s of ['orders', 'menu', 'staff', 'settings']) r.result.createObjectStore(s, { keyPath: 'id' }); };
      r.onsuccess = () => { const tx = r.result.transaction(['orders', 'menu'], 'readwrite');
        tx.objectStore('orders').put({ id: 'old1', table: '9', status: 'SETTLED', lines: [], kots: [], payments: [], openedAt: 1, settledAt: 2, covers: 2 });
        tx.objectStore('menu').put({ id: 'old-dish', name: 'Old favourite', cat: 'Mains', course: 'Mains', station: 'KITCHEN', pricePaise: 50000, mods: [] });
        tx.oncomplete = () => { r.result.close(); res(); }; tx.onerror = rej; };
      r.onerror = rej;
    }));
    await page.goto(web.url); await page.waitForSelector('.signin');
    assert.equal(await page.locator('dialog[open] .bigpin').count(), 0, 'seeded a fresh owner over an existing restaurant');
    assert.equal((await idb(page, 'orders'))[0].id, 'old1');
    assert.equal((await idb(page, 'menu'))[0].name, 'Old favourite');
    assert.deepEqual(await idb(page, 'outbox'), []); // the new stores exist and are empty
    await ctx.close();
  });

  t('a second browser context is a till of its own, not a window onto the first', async () => {
    const a = await device(browser, web.url); await firstSignIn(a.page); await seat(a.page, '7');
    const b = await device(browser, web.url); await firstSignIn(b.page);
    await goTo(b.page, '#/floor');
    assert.equal(await b.page.locator('[data-table="7"].free').count(), 1);
    await a.ctx.close(); await b.ctx.close();
  });

  t('five edits to one table queue one outbox entry', async () => {
    const { ctx, page } = await device(browser, web.url);
    await firstSignIn(page); await seat(page, '2');
    for (let i = 0; i < 5; i++) await ring(page, 'Butter naan');
    const orders = (await idb(page, 'outbox')).filter(e => e.store === 'orders');
    assert.equal(orders.length, 1);
    assert.equal((await idb(page, 'orders'))[0].lines[0].qty, 5);
    await ctx.close();
  });

  t('a till that already holds a restaurant is never seeded over, even with staff and settings gone', async () => {
    const { ctx, page } = await device(browser, web.url);
    await firstSignIn(page); await seat(page, '3');
    await page.evaluate(() => new Promise(res => { const r = indexedDB.open('saba'); r.onsuccess = () => {
      const tx = r.result.transaction(['staff', 'settings'], 'readwrite'); tx.objectStore('staff').clear(); tx.objectStore('settings').clear();
      tx.oncomplete = () => { r.result.close(); res(); }; }; }));
    await page.evaluate(() => localStorage.clear());
    await page.reload(); await page.waitForTimeout(800);
    assert.equal(await page.locator('dialog[open] .bigpin').count(), 0, 'it offered a fresh owner PIN over existing orders');
    assert.equal((await idb(page, 'orders')).length, 1);
    assert.equal((await idb(page, 'staff')).length, 0);
    await ctx.close();
  });

  t('shared: A founds, B joins by link and signs in, a bill raised offline arrives, spells merge everywhere', async () => {
    const pg = await mockPostgrest();
    try {
      const A = await device(browser, web.url);
      await firstSignIn(A.page); await seat(A.page, '4'); await ring(A.page, 'Dal Saba');
      await goTo(A.page, '#/setup');
      await A.page.fill('input[name=url]', pg.url); await A.page.fill('input[name=key]', pg.key);
      await A.page.click('button:has-text("Connect")'); await A.page.waitForSelector('text=Add another device');
      assert.ok([...pg.rows.keys()].some(k => k.startsWith('orders::')), 'A pushed its table');
      assert.ok(![...pg.rows.values()].some(r => r.kind === 'staff' && 'pin' in r.payload), 'a PIN reached the shared database');
      const link = await A.page.inputValue('input.mono');

      // B: a fresh device opens the pairing link.
      const B = await device(browser, link);
      await B.page.click('button:has-text("Join")');
      const dl = B.page.waitForEvent('download');
      await B.page.click('dialog[open] button:has-text("Back up and join")');
      await dl; await B.page.waitForSelector('dialog[open]:has-text("Joined")'); await ok(B.page);
      // B never had the owner's PIN: the owner sets one here, then signs in.
      await B.page.click('.person:has-text("Owner")');
      await B.page.waitForSelector('dialog[open] .bigpin');
      const pinB = (await B.page.textContent('dialog[open] .bigpin')).trim(); await ok(B.page);
      await signIn(B.page, 'Owner', pinB);
      await goTo(B.page, '#/floor'); await B.page.waitForSelector('[data-table="4"].open');

      // B loses the network and still bills a table: the number comes from the device, tagged.
      await B.ctx.setOffline(true);
      await seat(B.page, '6'); await ring(B.page, 'Butter naan');
      await B.page.click('[data-fire]'); await B.page.waitForTimeout(150);
      await goTo(B.page, '#/bills'); await B.page.click('td a:has-text("6")'); await B.page.click('[data-action=raise]'); await B.page.waitForTimeout(300);
      const billB = (await idb(B.page, 'orders')).find(o => o.table === '6');
      assert.equal(billB.invoice.source, 'DEVICE'); assert.match(billB.invoice.no, /^INV-\d{4}-[A-Z0-9]{2}$/);
      await B.ctx.setOffline(false); await syncNow(B.page); await syncNow(A.page);
      assert.equal((await idb(A.page, 'orders')).find(o => o.table === '6')?.invoice.no, billB.invoice.no);

      // Both clock the owner in while offline; afterwards both, and a third device, hold both spells.
      await A.ctx.setOffline(true); await B.ctx.setOffline(true);
      for (const d of [A, B]) { await goTo(d.page, '#/hours'); await d.page.click('button:has-text("Clock in")'); await d.page.waitForTimeout(200); }
      await A.ctx.setOffline(false); await B.ctx.setOffline(false);
      await syncNow(A.page); await syncNow(B.page); await syncNow(A.page); // B's push must merge with A's, not replace it
      assert.equal(pg.rows.get([...pg.rows.keys()].find(k => k.startsWith('attendance::'))).payload.spells.length, 2, 'the shared copy lost a spell');
      const spells = async d => (await idb(d.page, 'attendance'))[0].spells.length;
      assert.equal(await spells(A), 2); assert.equal(await spells(B), 2);
      const C = await device(browser, link);
      await C.page.click('button:has-text("Join")');
      await C.page.click('dialog[open] button:has-text("Back up and join")');
      await C.page.waitForSelector('dialog[open]:has-text("Joined")'); await ok(C.page);
      assert.equal(await spells(C), 2);
      for (const d of [A, B, C]) { assert.deepEqual(d.page.errors, []); await d.ctx.close(); }
    } finally { await pg.close(); }
  });

  t('parity: one whole service gives the same figures on the server till and the browser till', async () => {
    const r = await parityRun(browser, web.url, {});
    assertSame(r.server, r.browser);
  });
  t('parity bites: a different service-charge rate on one side fails with a readable diff', async () => {
    const r = await parityRun(browser, web.url, { browserService: 1250 });
    assert.throws(() => assertSame(r.server, r.browser), e => /service/.test(e.message));
  });

  for (const width of [360, 390, 820, 1440]) {
    t(`at ${width}px nothing scrolls sideways and sign-out is reachable on every screen`, async () => {
      const { ctx, page } = await device(browser, web.url, { width, height: 800 });
      await firstSignIn(page); await seat(page, '5', 4); await ring(page, 'Lamb dum biryani'); await ring(page, 'Galouti kebab');
      const orderId = (await idb(page, 'orders'))[0].id;
      for (const hash of ['#/floor', `#/order/${orderId}`, `#/bill/${orderId}`, '#/bills', '#/kitchen', '#/book', '#/menu', '#/hours', '#/takings', '#/staff', '#/setup']) {
        await goTo(page, hash); await page.waitForSelector('main.page');
        const bad = await page.evaluate(() => {
          const vw = window.innerWidth, out = [];
          if (document.documentElement.scrollWidth > vw) out.push(`page is ${document.documentElement.scrollWidth}px wide`);
          for (const el of document.querySelectorAll('main.page *, header.top *, nav.tabs')) {
            const r = el.getBoundingClientRect();
            if (!r.width || r.right <= vw + 1) continue;
            let p = el.parentElement, scrolls = false;
            while (p) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') { scrolls = true; break; } p = p.parentElement; }
            if (!scrolls && el.closest('dialog') === null) out.push(`${el.tagName.toLowerCase()}.${el.className} reaches ${Math.round(r.right)}px`);
          }
          const so = document.querySelector('[data-testid=signout]').getBoundingClientRect();
          if (!(so.width && so.right <= vw && so.bottom <= window.innerHeight && so.top >= 0)) out.push('sign-out is not reachable');
          return out.slice(0, 5);
        });
        assert.deepEqual(bad, [], `${hash} at ${width}px`);
      }
      assert.deepEqual(page.errors, []);
      await ctx.close();
    });
  }

  t('(stop the browser)', async () => { await browser.close(); await web.close(); });
});

// --- parity ------------------------------------------------------------------

// One whole service, written once, run through any `call(route, body)`.
async function service(call, as) {
  const owner = await as('owner'), cap = await as('captain');
  const s1 = await owner('POST', '/api/settings', { settings: { serviceChargeBp: as.serviceBp } });
  if (!s1.ok) throw new Error('settings: ' + JSON.stringify(s1));
  const run = async (table, withService) => {
    const { orderId } = await cap('POST', '/api/open', { table, covers: 4 });
    const c = body => cap('POST', '/api/cmd', { orderId, ...body });
    await c({ op: 'ring', itemId: 'm1', qty: 2, mods: ['Extra ulte tawa paratha'] }); // a modifier that moves the price
    await c({ op: 'ring', itemId: 'm8', half: true });
    await c({ op: 'ring', itemId: 'm9', qty: 3 });
    await c({ op: 'ring', itemId: 'm6' });
    await c({ op: 'fire' });
    const st = await cap('GET', '/api/state');
    const naan = st.orders.find(o => o.id === orderId).lines.find(l => l.itemId === 'm9');
    await c({ op: 'comp', lineId: naan.id, reason: 'burnt', approverPin: as.ownerPin });
    await c({ op: 'discount', bp: 1750, reason: 'regulars', approverPin: as.ownerPin }); // above the threshold: needs a manager
    if (!withService) await c({ op: 'service', on: false, reason: 'complaint', approverPin: as.ownerPin });
    await c({ op: 'bill' });
    await c({ op: 'pay', tender: 'CASH', paise: 123457 }); // a part payment
    const { lines, ...cost } = (await cap('GET', '/api/state')).orders.find(x => x.id === orderId).cost;
    return { ...cost, lines: lines.map(l => [l.gross, l.amount]) }; // line ids differ between tills; the figures must not
  };
  const withSc = await run('1', true), without = await run('2', false);
  const tk = await owner('GET', '/api/takings');
  const { list, day, shift, ...takings } = tk;
  return { withSc, without, takings };
}

async function parityRun(browser, url, { browserService = 1000 }) {
  // The server till, over real HTTP.
  const srv = await spawnTill();
  let server;
  try {
    const capPin = (await srv.as(srv.ownerToken)('POST', '/api/staff', { person: { name: 'Asha', role: 'captain' } })).body;
    const as = async who => { const token = who === 'owner' ? srv.ownerToken : await srv.login(capPin.id, capPin.pin);
                              return async (m, p, b) => (await srv.call(m, p, b, token)).body; };
    as.ownerPin = srv.ownerPin; as.serviceBp = 1000;
    server = await service(null, as);
  } finally { await srv.stop(); }
  // The browser till, in a real page, through the same object its screens use.
  const { ctx, page } = await device(browser, url);
  const ownerPin = await firstSignIn(page);
  const browserFigures = await page.evaluate(async ({ ownerPin, serviceBp, src }) => {
    const till = window.__saba;
    const owner = (await till.roster()).find(s => s.role === 'admin');
    const call = (m, p, b) => till.call(`${m} ${p}`, b).then(r => r.body);
    const cap = await call('POST', '/api/staff', { person: { name: 'Asha', role: 'captain' } });
    const as = async who => {
      const [id, pin] = who === 'owner' ? [owner.id, ownerPin] : [cap.id, cap.pin];
      return async (m, p, b) => { await till.call('POST /api/login', { staffId: id, pin }); return call(m, p, b); };
    };
    as.ownerPin = ownerPin; as.serviceBp = serviceBp;
    const service = new Function('return ' + src)();
    return service(null, as);
  }, { ownerPin, serviceBp: browserService, src: service.toString() });
  await ctx.close();
  return { server, browser: browserFigures };
}

function assertSame(a, b) {
  const diffs = [];
  const walk = (x, y, path) => {
    if (x && typeof x === 'object') { for (const k of new Set([...Object.keys(x), ...Object.keys(y || {})])) walk(x[k], y?.[k], path + '.' + k); }
    else if (x !== y) diffs.push(`${path}: server ${JSON.stringify(x)} vs browser ${JSON.stringify(y)}`);
  };
  walk(a, b, 'bill');
  if (diffs.length) throw new Error('The two tills disagree:\n  ' + diffs.join('\n  '));
}
