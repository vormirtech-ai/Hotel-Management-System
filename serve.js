// A static server with no dependencies, for running the browser till from a
// folder: `node serve.js [port]`. Browsers block ES modules and IndexedDB on
// file:// pages, so double-clicking index.html cannot work; this can.
// (For the restaurant's shared till, run `npm start` instead.)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, normalize, sep, extname, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.sql': 'text/plain; charset=utf-8' };

export function serve(port = 8000) {
  return http.createServer(async (req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = resolve(ROOT, '.' + normalize(rel).replace(/\\/g, '/'));
    try {
      if (!file.startsWith(ROOT + sep) || !(await stat(file)).isFile()) throw new Error();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(await readFile(file));
    } catch { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); }
  }).listen(port, () => console.log(`Saba (browser till) at http://localhost:${port}/`));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) serve(Number(process.argv[2]) || 8000);
