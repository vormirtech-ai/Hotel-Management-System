// A stand-in for Supabase's PostgREST, holding rows in memory: just enough of
// the API Saba uses, with the same rules as saba-setup.sql — the server stamps
// updated_at (one timestamp per request, like now() in a transaction), staff
// payloads carrying a PIN are refused, and a wrong key is a 401.
import http from 'node:http';

export function mockPostgrest({ key = 'anon-key', port = 0 } = {}) {
  const rows = new Map(); // "kind::ref" -> row
  let counter = 0, tick = 0, requests = 0;
  const stamp = () => { tick++; return new Date(Date.UTC(2026, 0, 1) + tick).toISOString().replace('Z', '123+00:00'); };
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*',
                 'access-control-expose-headers': 'content-range' };
  const send = (res, status, body, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...cors, ...extra }); res.end(body === undefined ? '' : JSON.stringify(body)); };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204);
    requests++;
    if (req.headers.apikey !== key) return send(res, 401, { message: 'Invalid API key' });
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    let body = ''; for await (const c of req) body += c;
    if (p === '/rest/v1/rpc/saba_next_no') return send(res, 200, ++counter);
    if (p === '/rest/v1/rpc/saba_peek_no') return send(res, 200, counter);
    if (p !== '/rest/v1/saba_sync') return send(res, 404, { code: 'PGRST205', message: 'relation not found' });
    if (req.method === 'POST') {
      const incoming = JSON.parse(body || '[]'), at = stamp();
      if (incoming.some(r => r.payload && 'pin' in r.payload)) return send(res, 400, { code: '23514', message: 'violates check constraint "saba_no_pins"' });
      for (const r of incoming) rows.set(`${r.kind}::${r.ref}`, { kind: r.kind, ref: r.ref, payload: r.payload, deleted: !!r.deleted, updated_at: at });
      return send(res, 201);
    }
    let list = [...rows.values()].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
    const gt = url.searchParams.get('updated_at');
    if (gt) list = list.filter(r => r.updated_at > gt.replace(/^gt\./, ''));
    if (url.searchParams.get('deleted') === 'is.false') list = list.filter(r => !r.deleted);
    const kind = url.searchParams.get('kind'), refIn = url.searchParams.get('ref');
    if (kind) list = list.filter(r => r.kind === kind.replace(/^eq\./, ''));
    if (refIn) { const refs = refIn.replace(/^in\.\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, '')); list = list.filter(r => refs.includes(r.ref)); }
    const total = list.length, limit = Number(url.searchParams.get('limit') || 1000);
    return send(res, 200, list.slice(0, limit), /count=exact/.test(req.headers.prefer || '') ? { 'content-range': `0-${Math.min(limit, total) - 1}/${total}` } : {});
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}`, key, rows, requests: () => requests,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }),
  })));
}
