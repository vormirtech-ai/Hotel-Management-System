// Setup (owner only): the restaurant's settings, the cancellation policy, the
// printer, backup and restore, and — on a browser till — the shared database.
import { h, ask, confirmBox, toast, tell } from '../core/dom.js';
import { CANCEL_POLICY } from '../shared/config.js';
import { SETUP_SQL } from '../shared/setup-sql.js';
import { FAILURE, cloud } from '../net/till/cloud.js';
import { btn, card, chip } from './ui.js';
import { saveFile } from './takings.js';
import { download } from '../net/till/local.js';

const b64 = o => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = s => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied.`, 'ok'); } catch { toast('Copy did not work here; select the text and copy it.', 'warn'); } };

// FOUNDED or JOINED. Joining replaces this device's records, so: ask, say how
// many would go, download a backup first. Never guess which one it is.
export async function connectFlow(ctx, conn) {
  const r = await ctx.till.connect(conn);
  if (!r.ok) { toast(FAILURE[r.kind] || r.message, 'error', 9000); return false; }
  if (r.mode === 'FOUNDED') { toast('Connected. This device\'s restaurant is now in the shared database.', 'ok'); return true; }
  const ok = await confirmBox('Join this restaurant?', `The shared database already holds a restaurant (${r.remote} records). ` +
    `Joining replaces the ${r.local} records on this device. A backup of this device downloads first.`, 'Back up and join', true);
  if (!ok) return false;
  const backup = await ctx.till.till.handle({ role: 'admin', name: 'join' }, 'GET /api/backup', {});
  download(`saba-before-join-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup));
  await ctx.till.adopt(conn);
  toast('Joined. Records are arriving.', 'ok');
  return true;
}

export async function setup(ctx) {
  const { S, call, refresh, till } = ctx;
  const s = S.settings, pct = bp => String(bp / 100);
  const fields = [
    ['restaurant', 'Restaurant name', s.restaurant], ['address', 'Address (printed on bills)', s.address], ['gstin', 'GSTIN', s.gstin],
    ['serviceChargeBp', 'Service charge %', pct(s.serviceChargeBp)], ['cgstBp', 'CGST %', pct(s.cgstBp)], ['sgstBp', 'SGST %', pct(s.sgstBp)],
    ['discountApprovalBp', 'Discount a captain may give without a manager, %', pct(s.discountApprovalBp)],
    ['tables', 'Tables (comma separated)', s.tables.join(', ')], ['tenders', 'Ways to pay', s.tenders.join(', ')],
    ['stations', 'Kitchen stations', s.stations.join(', ')], ['courses', 'Courses, in order', s.courses.join(', ')],
    ['printer', 'Kitchen printer (tcp://192.168.1.50:9100 or a device path)', s.printer], ['printerColumns', 'Printer columns', String(s.printerColumns)],
  ];
  const form = h('form.settings', { onsubmit: async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const list = k => f[k].split(',').map(x => x.trim()).filter(Boolean);
    const bp = k => Math.round(Number(f[k]) * 100);
    const r = await call('POST /api/settings', { settings: { restaurant: f.restaurant, address: f.address, gstin: f.gstin,
      serviceChargeBp: bp('serviceChargeBp'), cgstBp: bp('cgstBp'), sgstBp: bp('sgstBp'), discountApprovalBp: bp('discountApprovalBp'),
      tables: list('tables'), tenders: list('tenders'), stations: list('stations'), courses: list('courses'),
      printer: f.printer.trim(), printerColumns: Number(f.printerColumns) || 48 } });
    if (r) { toast('Saved.', 'ok'); refresh(); }
  } }, fields.map(([name, label, value]) => h('label.field', h('span', label), h('input', { name, value: value ?? '' }))),
    h('div.row.end', h('button.primary', { type: 'submit' }, 'Save settings')));

  const restore = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    let backup; try { backup = JSON.parse(await file.text()); } catch { return toast('That file is not a Saba backup.', 'error'); }
    const n = Object.values(backup.stores || {}).reduce((a, v) => a + v.length, 0);
    if (!await confirmBox('Restore this backup?', `Everything on this till is replaced by the ${n} records in the file. ` +
      (till.mode === 'server' ? 'A safety copy of the current records is saved in the till\'s backups folder first.' : 'A safety copy of the current records downloads first.'), 'Restore', true)) return;
    const r = await call('POST /api/restore', { backup });
    if (r) { toast('Restored.', 'ok'); refresh(); }
  } });

  const parts = [
    h('div.head', h('h1', 'Setup')),
    card(h('h2', 'The restaurant'), form),
    card(h('h2', 'Cancelling a table'), h('ol', CANCEL_POLICY.map(p => h('li', p)))),
    card(h('h2', 'Backup'), h('p.muted', 'One file holds everything. Keep a copy off this machine.'),
      h('div.row.wrap', btn('Download a backup', () => saveFile(ctx, 'GET /api/backup', {}, `saba-backup-${S.today}.json`), 'primary'),
        btn('Restore from a file…', () => restore.click(), 'ghost'), restore)),
  ];
  if (till.mode === 'server') {
    parts.push(card(h('h2', 'Where the records live'), h('p', 'On this till, in data/saba.db on the computer running it. Every screen in the building talks to that one computer. Back it up.')));
  } else parts.push(sharing(ctx));
  return parts;
}

function sharing(ctx) {
  const { till } = ctx, conn = till.getConn() || {}, st = till.sync.status;
  const url = h('input', { name: 'url', value: conn.url || '', placeholder: 'https://xxxx.supabase.co' });
  const key = h('input', { name: 'key', value: conn.key || '', placeholder: 'anon public key', autocomplete: 'off' });
  const read = () => ({ url: url.value.trim(), key: key.value.trim() });
  const pair = conn.enabled ? location.href.split('#')[0] + '#/join/' + b64({ u: conn.url, k: conn.key }) : null;
  return card(h('h2', 'Shared database'),
    h('p', conn.enabled ? [chip('Shared', 'green'), ` ${conn.mode === 'JOINED' ? 'Joined' : 'Founded'} · this device is ${till.deviceTag}` +
      (st.lastSync ? ` · last synced ${new Date(st.lastSync).toLocaleTimeString()}` : '') + ` · ${st.queued} queued`] :
      [chip('This device only', 'gold'), ' Records are kept in this browser and nowhere else. Connect a free Supabase project to share them across devices.']),
    st.error ? h('p.warn', 'Last sync failed: ' + st.error + '. It retries on its own.') : null,
    h('ol.steps', h('li', 'Create a free project at supabase.com.'), h('li', 'Open its SQL editor, paste the SQL below, and run it.'),
      h('li', 'Paste the project URL and the "anon public" key from Project Settings → API. Never the service role key.')),
    h('label.field', h('span', 'Project URL'), url), h('label.field', h('span', 'anon public key'), key),
    h('div.row.wrap',
      btn('Test', async () => { const r = await cloud(read()).test(); toast(r.ok ? 'The project answers and the setup SQL has been run.' : FAILURE[r.kind] || r.message, r.ok ? 'ok' : 'error', 9000); }, 'ghost'),
      btn(conn.enabled ? 'Reconnect' : 'Connect', async () => { if (await connectFlow(ctx, read())) ctx.paint(); }, 'primary'),
      conn.enabled ? btn('Sync now', async () => { await till.sync.once(); ctx.paint(); }, 'ghost', { 'data-action': 'sync' }) : null,
      conn.enabled ? btn('Stop sharing on this device', () => { till.disconnect(); ctx.paint(); }, 'ghost danger-text') : null),
    pair ? h('div', h('h3', 'Add another device'), h('p.muted', 'Open this link on the next device (send it on WhatsApp, or type it). It carries the connection, so keep it within the restaurant.'),
      h('div.row', h('input.mono', { value: pair, readOnly: true, onfocus: e => e.target.select() }), btn('Copy link', () => copy(pair, 'Link')))) : null,
    h('h3', 'Setup SQL'), h('textarea.mono', { readOnly: true, rows: 10, value: SETUP_SQL }), btn('Copy SQL', () => copy(SETUP_SQL, 'SQL'), 'ghost'),
    h('p.muted.small', 'The anon key is public by design — any device holding it can read and write the shared records. Saba keeps PINs off the shared database entirely, and the till that raised a bill is the only one that can change it.'));
}

// #/join/<code>: a new device joining by link. Allowed without signing in only
// while this device holds no tables; after that, only the owner from Setup.
export async function join(ctx) {
  const { till, arg } = ctx;
  if (till.mode !== 'browser') return [h('h1', 'Join'), h('p', 'This screen is talking to a till. Every device here already shares it.')];
  let conn = null; try { conn = arg ? unb64(arg) : null; } catch { /* bad link */ }
  const hasTables = (await till.io.all('orders')).length > 0;
  if (hasTables && (await till.me())?.role !== 'admin')
    return [h('h1', 'Join a restaurant'), h('p', 'This device already has tables on it. Sign in as the owner and use Setup to change where it shares.'), h('a.button', { href: '#/' }, 'Sign in')];
  const url = h('input', { value: conn?.u || '', placeholder: 'https://xxxx.supabase.co' }), key = h('input', { value: conn?.k || '', autocomplete: 'off' });
  return [h('section.card.signin', h('img.logo', { src: 'logo-256.webp', alt: '', width: 120, height: 120 }), h('h1', 'Join a restaurant'),
    h('p.muted', 'This device will share the restaurant\'s records. Anything already on it is backed up and replaced.'),
    h('label.field', h('span', 'Project URL'), url), h('label.field', h('span', 'anon public key'), key),
    h('div.row.end', h('a.button.ghost', { href: '#/' }, 'Not now'),
      btn('Join', async () => { if (await connectFlow(ctx, { url: url.value.trim(), key: key.value.trim() })) { await tell('Joined', h('p', 'Next, the owner sets a PIN on this device.')); location.hash = '#/'; } }, 'primary')))];
}
