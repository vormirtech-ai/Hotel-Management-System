// Which till is this screen talking to? If the page was served by a Saba server
// till, every call goes to it over HTTP. Otherwise (GitHub Pages, any static
// host) the till lives in this browser. The views see one interface either way:
// call(route, body) -> { status, body }.
//
// Invariant (server mode): commands are replayed in the order they were given.
// "Add two lamb racks" then "fire the table" must reach the kitchen in that
// order, or the docket goes out short. Each carries a key, so a command that
// did arrive before the line dropped is not applied twice.

import { startLocalTill } from './till/local.js';

const TOKEN = 'saba.token', QUEUE = 'saba.queue';
const ls = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* blocked storage */ } },
};
const key = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());

async function fetchJson(path, { method = 'GET', body, token, timeout = 12000 } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(path, { method, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.text(), net: true };
  } catch (e) { return { status: 0, body: { error: 'The till cannot be reached.' }, net: false }; }
  finally { clearTimeout(t); }
}

export async function connectTill({ onChange }) {
  const ping = await fetchJson('api/ping', { timeout: 2500 });
  if (ping.status === 200 && ping.body?.saba === 'till') return serverTill(ping.body, onChange);
  return startLocalTill({ onChange });
}

function serverTill(ping, onChange) {
  const status = { state: 'till', queued: (ls.get(QUEUE) || []).length, down: false, restaurant: ping.restaurant };
  let es = null, replaying = false;

  function listen() {
    es?.close();
    const token = ls.get(TOKEN);
    if (!token) return;
    es = new EventSource('api/events?t=' + encodeURIComponent(token));
    es.onmessage = () => { if (status.down) { status.down = false; replay(); } onChange(); };
    es.onerror = () => { status.down = true; onChange('status'); };
  }

  async function replay() {
    if (replaying) return; replaying = true;
    try {
      let q;
      while ((q = ls.get(QUEUE) || []).length) {
        const [first] = q;
        const r = await fetchJson('api/cmd', { method: 'POST', body: first.body, token: ls.get(TOKEN) });
        if (!r.net) { status.down = true; break; }
        ls.set(QUEUE, (ls.get(QUEUE) || []).slice(1));
        if (r.status !== 200) onChange({ refusedLater: `A queued "${first.body.op}" was refused: ${r.body.error}` });
      }
    } finally {
      replaying = false; status.queued = (ls.get(QUEUE) || []).length;
      if (status.queued) setTimeout(replay, 3000);
      onChange('status');
    }
  }

  async function call(route, body = {}) {
    const [method, path] = route.split(' ');
    const token = ls.get(TOKEN);
    let url = path.slice(1);
    if (method === 'GET' && Object.keys(body).length) url += '?' + new URLSearchParams(body);
    if (route === 'POST /api/cmd') {
      body = { ...body, key: body.key || key() };
      // Behind a queue, a new command waits its turn, or it would overtake the ones before it.
      if ((ls.get(QUEUE) || []).length) { ls.set(QUEUE, [...ls.get(QUEUE), { body }]); status.queued++; onChange('status'); return { status: 202, body: { queued: true } }; }
    }
    const r = await fetchJson(url, { method, body: method === 'POST' ? body : undefined, token });
    if (!r.net && route === 'POST /api/cmd') {
      ls.set(QUEUE, [...(ls.get(QUEUE) || []), { body }]); status.queued++; status.down = true;
      setTimeout(replay, 3000); onChange('status');
      return { status: 202, body: { queued: true } };
    }
    if (route === 'POST /api/login' && r.status === 200) { ls.set(TOKEN, r.body.token); listen(); }
    if (route === 'POST /api/logout') { ls.set(TOKEN, null); es?.close(); }
    if (r.status === 401 && route !== 'POST /api/login') ls.set(TOKEN, null);
    return r;
  }

  listen();
  if (status.queued) replay();
  return {
    mode: 'server', call, status, sync: { status, once: async () => status },
    me: async () => { if (!ls.get(TOKEN)) return null; const r = await call('GET /api/state'); return r.status === 200 ? r.body.me : null; },
    roster: async () => (await fetchJson('api/ping')).body?.staff || ping.staff,
    download: async (path, name) => {
      const r = await fetch(path, { headers: { authorization: 'Bearer ' + ls.get(TOKEN) } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click();
    },
  };
}
