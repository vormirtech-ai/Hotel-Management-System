// Boot, the router and the repaint loop. Finds the till (server or browser),
// signs somebody in, and repaints the current screen whenever the till says
// something changed.
//
// Invariant: a repaint never happens under somebody's thumb. While a dialog is
// open or a field has focus, a change from another device is held and painted
// when they finish — otherwise the kitchen bumping a ticket would wipe the
// note a captain is typing.

import { h, toast, highlight, ask, tell, isOpenDialog } from './dom.js';
import { connectTill } from '../net/api.js';
import { screensOf } from '../shared/perms.js';
import { VIEWS, TITLES } from '../views/index.js';

const main = () => document.getElementById('main');
const app = { till: null, S: null, me: null, pending: false };

const route = () => {
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return { name, arg: rest.join('/') };
};
export const go = hash => { if (location.hash === hash) paint(); else location.hash = hash; };

async function refresh() {
  if (!app.me) return;
  const r = await app.till.call('GET /api/state');
  if (r.status === 401) { app.me = null; app.S = null; return paint(); }
  if (r.status === 200) { app.S = r.body; app.me = r.body.me; app.err = null; }
  else app.err = r.body?.error || 'The till did not answer.';
  paint();
}

// Every order command goes through here: it asks for a reason or a manager's
// PIN when the till says one is needed, and turns a refusal into a sentence.
async function act(body, { quiet = false } = {}) {
  let r = await app.till.call('POST /api/cmd', body);
  for (let tries = 0; r.status === 409 && (r.body.needReason || r.body.needPin) && tries < 4; tries++) {
    if (r.body.needReason) {
      const v = await ask({ title: 'Reason', text: 'Say why. It is written in the audit trail.', fields: [{ name: 'reason', label: 'Reason', required: true }] });
      if (!v) return null; body = { ...body, reason: v.reason };
    } else {
      const v = await ask({ title: "Manager's PIN", text: r.body.error + ' A manager can approve it here.',
                            fields: [{ name: 'pin', label: 'PIN', type: 'password', inputmode: 'numeric', required: true }], ok: 'Approve' });
      if (!v) return null; body = { ...body, approverPin: v.pin };
    }
    r = await app.till.call('POST /api/cmd', body);
  }
  if (r.status === 202) toast('The line to the till is down. Saved here and will go through in order.', 'warn');
  else if (r.status !== 200) { toast(r.body.error || 'That did not work.', 'error'); highlight(r.body.focus); return null; }
  else if (!quiet && r.body.kots?.length) toast(`Fired: ${r.body.kots.join(', ')}`, 'ok');
  await refresh();
  return r.body;
}

async function call(routeName, body) {
  const r = await app.till.call(routeName, body);
  if (r.status !== 200) { toast(r.body?.error || 'That did not work.', 'error'); highlight(r.body?.focus); return null; }
  return r.body;
}

// --- the frame around every screen ---------------------------------------------

function indicator() {
  const st = app.till.sync?.status || {};
  let text, cls;
  if (app.till.mode === 'server') {
    text = st.down ? `Line down${st.queued ? ` · ${st.queued} waiting` : ''}` : 'Till connected';
    cls = st.down ? 'amber' : 'green';
  } else if (st.state === 'shared') {
    const ago = st.lastSync ? Math.max(0, Math.round((Date.now() - st.lastSync) / 60000)) : null;
    text = `Shared${ago !== null ? ` · ${ago ? ago + 'm ago' : 'just now'}` : ''}${st.queued ? ` · ${st.queued} queued` : ''}${st.error ? ' · retrying' : ''}`;
    cls = st.error ? 'amber' : 'green';
  } else { text = 'This device only'; cls = 'amber'; }
  const canSetup = app.me && screensOf(app.me.role).includes('setup');
  return h('button.sync.' + cls, { title: app.till.mode === 'server' ? 'Every screen in the building talks to one till.' : 'Where this device keeps its records. Tap for setup.',
                                   onclick: () => canSetup ? go('#/setup') : toast(text) }, h('span.dot'), text);
}

function frame(content) {
  const screens = screensOf(app.me.role), { name } = route();
  const cur = name === 'bill' ? 'bills' : name;
  return [
    h('header.top',
      h('a.brand', { href: '#/' + (screens[0] || '') }, h('img', { src: 'logo-64.webp', alt: '', width: 32, height: 32 }), h('span', app.S?.settings.restaurant || 'Saba')),
      indicator(),
      h('div.who', h('span.name', app.me.name), h('button.ghost.small', { onclick: signOut, 'data-testid': 'signout' }, 'Sign out'))),
    h('nav.tabs', { 'aria-label': 'Screens' }, screens.map(s => h('a' + (s === cur ? '.on' : ''), { href: '#/' + s }, h('span.ic', ICONS[s]), h('span', TITLES[s])))),
    h('main.page', content),
  ];
}
const ICONS = { floor: '▦', order: '✎', kitchen: '♨', bills: '₹', book: '☷', menu: '☰', hours: '◷', takings: '∑', staff: '☺', setup: '⚙' };

async function signOut() { await app.till.call('POST /api/logout'); app.me = null; app.S = null; go('#/'); }

// --- sign in ------------------------------------------------------------------

async function signInScreen() {
  const box = h('section.signin');
  const firstPin = app.till.firstPin?.();
  if (firstPin) {
    await tell('Your owner PIN', h('div', h('p', 'This till has just been set up. Sign in as ', h('b', firstPin.owner.name), ' with:'),
      h('p.bigpin', firstPin.pin), h('p.muted', 'Write it down now. It is shown this once and nobody can read it back. ',
        'There is no recovery for a browser till, so keep it somewhere safe.')), 'I have written it down');
    app.till.ackFirstPin();
  }
  const staff = await app.till.roster();
  const usable = staff.filter(s => s.hasPin !== false);
  box.append(h('img.logo', { src: 'logo-256.webp', alt: 'Saba Fine Dine', width: 160, height: 160 }),
             h('h1', 'Who is signing in?'));
  if (app.till.mode === 'browser' && staff.length && !usable.length) {
    box.append(h('p.muted', 'This device joined a restaurant. PINs never leave the device they were set on, so the owner sets one here first.'),
      h('div.grid.people', staff.filter(s => s.role === 'admin').map(s => h('button.person', { onclick: async () => {
        try { const pin = await app.till.claimOwner(s.id); await tell('Owner PIN for this device', h('div', h('p.bigpin', pin), h('p.muted', 'Shown once. Set everyone else\'s PIN under Staff.'))); paint(); }
        catch (e) { toast(e.message, 'error'); }
      } }, h('b', s.name), h('small', 'owner')))));
    return box;
  }
  box.append(h('div.grid.people', usable.map(s => h('button.person', { 'data-staff': s.id, onclick: () => pinFor(s) }, h('b', s.name), h('small', s.role)))));
  const missing = staff.length - usable.length;
  if (missing) box.append(h('p.muted', `${missing} more ${missing > 1 ? 'people have' : 'person has'} no PIN on this device yet. The owner can set one under Staff.`));
  if (app.till.mode === 'browser') box.append(h('p.muted.small', 'Running in this browser. ', h('a', { href: '#/join' }, 'Join a restaurant\'s shared database')));
  return box;
}
async function pinFor(s) {
  const v = await ask({ title: s.name, fields: [{ name: 'pin', label: 'PIN', type: 'password', inputmode: 'numeric', required: true }], ok: 'Sign in' });
  if (!v) return;
  const r = await app.till.call('POST /api/login', { staffId: s.id, pin: v.pin });
  if (r.status !== 200) return toast(r.body.error, 'error');
  app.me = r.body.staff;
  await refresh();
  const screens = app.S ? app.S.me.screens : [];
  if (!screens.includes(route().name)) go('#/' + screens[0]);
}

// --- repaint ----------------------------------------------------------------------

let painting = false;
async function paint() {
  if (isOpenDialog() || (document.activeElement && main()?.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) {
    app.pending = true; return;
  }
  if (painting) { app.pending = true; return; }
  painting = true; app.pending = false;
  try {
    const { name, arg } = route();
    if (name === 'join') { main().replaceChildren(h('main.page', await VIEWS.join({ ...ctx(), arg }))); return; }
    if (!app.me) { main().replaceChildren(await signInScreen()); return; }
    if (!app.S) {
      if (!app.err) { main().replaceChildren(h('p.page.muted', 'Loading…')); return void refresh(); }
      main().replaceChildren(h('section.card.signin', h('h2', 'Cannot load this screen'), h('p', app.err),
        h('button.primary', { onclick: () => { app.err = null; paint(); } }, 'Try again')));
      return;
    }
    const screens = app.S.me.screens;
    const view = name === 'bill' ? 'bills' : name;
    if (!screens.includes(view)) return go('#/' + screens[0]);
    const content = await VIEWS[name === 'bill' ? 'bill' : view]({ ...ctx(), arg });
    main().replaceChildren(...frame(content));
  } catch (e) {
    console.error(e);
    main().replaceChildren(h('section.card', h('h2', 'This screen hit a problem'), h('p', 'Your records are safe. Go back to the floor and try again.'),
      h('a.button', { href: '#/floor' }, 'Floor')));
  } finally {
    painting = false;
    if (app.pending) setTimeout(paint, 50);
  }
}
const ctx = () => ({ S: app.S, me: app.me, till: app.till, go, act, call, refresh, paint });

document.addEventListener('focusout', () => setTimeout(() => { if (app.pending) paint(); }, 0));
document.addEventListener('close', () => setTimeout(() => { if (app.pending) paint(); }, 0), true);
window.addEventListener('hashchange', paint);
setInterval(() => { if (app.S) paint(); }, 30000); // ticket ages and "synced 2m ago" keep moving

export async function boot() {
  try {
    app.till = await connectTill({
      onChange: what => {
        if (what && what.refusedLater) toast(what.refusedLater, 'error', 9000);
        if (what === 'status') { const s = document.querySelector('.sync'); if (s && app.me) s.replaceWith(indicator()); return; }
        refresh();
      },
    });
  } catch (e) {
    console.error(e);
    main().replaceChildren(h('section.card.signin', h('img.logo', { src: 'logo-256.webp', alt: '', width: 120, height: 120 }),
      h('h1', 'This browser will not keep anything'),
      h('p', 'Saba could not open storage here — this is usually a private window or a locked-down browser. Nothing entered on this page would survive closing the tab, so it will not pretend to be a till.'),
      h('p', 'Open Saba in a normal browser window, or point this device at the restaurant\'s till.')));
    window.__sabaStarted = true;
    return;
  }
  document.body.dataset.mode = app.till.mode;
  window.__saba = app.till; // the same object the screens use; for support and the parity test, it grants nothing the page lacks
  app.me = await app.till.me();
  if (app.me) await refresh(); else await paint();
  window.__sabaStarted = true;
}
