// The shared database over plain fetch (Supabase / PostgREST). Every call has a
// timeout and fails soft: it returns { ok, status, data, kind, message } and
// never throws into the interface. `kind` names what is wrong in words the
// Setup screen can show: unreachable, key, table, function.

export function cloud(conn, fetchImpl = (...a) => fetch(...a)) {
  const base = String(conn.url || '').replace(/\/+$/, '') + '/rest/v1';
  const headers = { apikey: conn.key, authorization: `Bearer ${conn.key}`, 'content-type': 'application/json' };

  async function call(path, { method = 'GET', body, prefer, timeout = 15000 } = {}) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetchImpl(base + path, { method, signal: ctl.signal, body: body === undefined ? undefined : JSON.stringify(body),
                                               headers: { ...headers, ...(prefer ? { prefer } : {}) } });
      const text = await r.text();
      let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (r.ok) return { ok: true, status: r.status, data, range: r.headers.get('content-range') };
      const code = data && data.code, msg = (data && (data.message || data.hint)) || text;
      const kind = r.status === 401 || r.status === 403 || /api key|jwt/i.test(msg) ? 'key'
        : code === 'PGRST202' || /function/i.test(msg) ? 'function'
        : code === 'PGRST205' || code === '42P01' || r.status === 404 ? 'table' : 'other';
      return { ok: false, status: r.status, kind, message: String(msg).slice(0, 300) };
    } catch (e) {
      return { ok: false, status: 0, kind: 'unreachable', message: e.name === 'AbortError' ? 'timed out' : e.message };
    } finally { clearTimeout(timer); }
  }

  return {
    async test() {
      if (!/^https:\/\/|^http:\/\/(localhost|127\.)/.test(conn.url || '')) return { ok: false, kind: 'url', message: 'The project URL starts with https://' };
      if (!conn.key) return { ok: false, kind: 'key', message: 'Paste the anon public key.' };
      const t = await call('/saba_sync?select=ref&limit=1');
      if (!t.ok) return t;
      const f = await call('/rpc/saba_peek_no', { method: 'POST', body: {} });
      return f.ok ? { ok: true } : { ...f, kind: f.kind === 'table' ? 'function' : f.kind };
    },
    async count() {
      const r = await call('/saba_sync?select=ref&deleted=is.false&limit=1', { prefer: 'count=exact' });
      return r.ok ? { ok: true, n: Number((r.range || '').split('/')[1]) || 0 } : r;
    },
    async nextNo() { const r = await call('/rpc/saba_next_no', { method: 'POST', body: {}, timeout: 6000 }); return r.ok ? Number(r.data) : null; },
    rows: (kind, refs) => call(`/saba_sync?select=ref,payload,deleted&kind=eq.${encodeURIComponent(kind)}&ref=in.(${refs.map(r => encodeURIComponent('"' + r + '"')).join(',')})`),
    push: rows => call('/saba_sync?on_conflict=kind,ref', { method: 'POST', body: rows, prefer: 'resolution=merge-duplicates,return=minimal' }),
    pull: (cursor, limit) => call(`/saba_sync?select=kind,ref,payload,deleted,updated_at&order=updated_at.asc&limit=${limit}` +
                                  (cursor ? `&updated_at=gt.${encodeURIComponent(cursor)}` : '')),
  };
}

export const FAILURE = {
  unreachable: 'Could not reach the project. Check the URL and that this device is online.',
  url: 'That does not look like a Supabase project URL. It starts with https:// and ends in .supabase.co',
  key: 'The project refused the key. Use the "anon public" key from Project Settings → API, not the service role key.',
  table: 'The project has no saba_sync table yet. Run the setup SQL below in the SQL editor, then test again.',
  function: 'The table is there but the saba_next_no function is not. Run the whole setup SQL again.',
  other: 'The project answered with an error.',
};
