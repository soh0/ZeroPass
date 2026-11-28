// خادم تطوير محلي: يخدم dist/ وينفّذ نفس واجهة المُرحّل في الذاكرة
// node scripts/dev.mjs [port]
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { postMessage, getMessages } from '../server/relay-core.mjs';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist');
const port = +process.argv[2] || 8787;
const mem = new Map();
const store = {
  list: async p => [...mem.keys()].filter(k => k.startsWith(p)),
  get: async k => mem.get(k),
  set: async (k, v) => { mem.set(k, v); },
  del: async k => { mem.delete(k); }
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/api\/relay\/([^/]+)$/);
  if (m) {
    let out;
    if (req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      out = await postMessage(store, m[1], body);
    } else out = await getMessages(store, m[1], url.searchParams.get('after'));
    res.writeHead(out[0], { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(out[1]));
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p.endsWith('/')) p += 'index.html';
  const file = join(root, p);
  try {
    if (!(await stat(file)).isFile()) throw 0;
    let body = await readFile(file);
    const head = { 'content-type': TYPES[extname(file)] || 'application/octet-stream' };
    // ضغط مثل Netlify عشان قياسات الأداء محليًا تكون واقعية
    if (/\.(js|css|html|json|svg|webmanifest)$/.test(file) && /gzip/.test(req.headers['accept-encoding'] || '')) { body = gzipSync(body); head['content-encoding'] = 'gzip'; }
    res.writeHead(200, head);
    res.end(body);
  } catch (e) {
    res.writeHead(404);
    res.end('not found');
  }
}).listen(port, () => console.log(`Zero Pass dev: http://localhost:${port}`));
