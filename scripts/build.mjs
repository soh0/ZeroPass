// البناء: يجمع الكود والتصميم، ينسخ الخطوط محليًا، ويولّد Service Worker للعمل بدون إنترنت
import { build } from 'esbuild';
import { mkdir, rm, writeFile, readFile, copyFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const fsrc = join(root, 'node_modules/@fontsource');
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'fonts'), { recursive: true });

/* ---------- الخطوط (عربي + لاتيني فقط) ---------- */
const FONTS = [
  ['Alexandria', 'alexandria', 'alexandria', [500, 700, 800], ['arabic', 'latin']],
  ['IBM Plex Sans Arabic', 'ibm-plex-sans-arabic', 'ibm-plex-sans-arabic', [400, 500, 600, 700], ['arabic', 'latin']],
  ['IBM Plex Sans', 'ibm-plex-sans', 'ibm-plex-sans', [400, 600], ['latin']],
  ['IBM Plex Mono', 'ibm-plex-mono', 'ibm-plex-mono', [400], ['latin']]
];
const RANGES = {
  arabic: 'U+0600-06FF, U+0750-077F, U+0870-088E, U+0890-0891, U+0898-08E1, U+08E3-08FF, U+200C-200E, U+2010-2011, U+204F, U+2E41, U+FB50-FDFF, U+FE70-FE74, U+FE76-FEFC',
  latin: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'
};
let fontCss = '';
for (const [family, pkg, prefix, weights, subsets] of FONTS) {
  for (const w of weights) for (const s of subsets) {
    const file = `${prefix}-${s}-${w}-normal.woff2`;
    await copyFile(join(fsrc, pkg, 'files', file), join(dist, 'fonts', file));
    fontCss += `@font-face{font-family:"${family}";font-style:normal;font-weight:${w};font-display:swap;src:url(fonts/${file}) format("woff2");unicode-range:${RANGES[s]}}\n`;
  }
}

/* ---------- الكود ---------- */
await build({
  entryPoints: { app: join(root, 'src/main.js') }, bundle: true, minify: true, format: 'esm', target: ['es2021', 'safari15'],
  outdir: dist, splitting: true, chunkNames: 'chunks/[name]-[hash]', legalComments: 'none', sourcemap: false
});
const cssOut = await build({ entryPoints: [join(root, 'src/styles.css')], bundle: true, minify: true, write: false, outfile: 'app.css' });
await writeFile(join(dist, 'app.css'), fontCss + cssOut.outputFiles[0].text);

/* ---------- ملفات ثابتة ---------- */
async function copyDir(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const f of await readdir(src)) {
    const s = join(src, f), d = join(dst, f);
    if ((await stat(s)).isDirectory()) await copyDir(s, d); else await copyFile(s, d);
  }
}
await copyDir(join(root, 'public'), dist);

/* ---------- index.html ---------- */
const hash = async f => createHash('sha256').update(await readFile(join(dist, f))).digest('hex').slice(0, 10);
const v = { js: await hash('app.js'), css: await hash('app.css') };
// تحميل مسبق للأجزاء اللي يستوردها app.js مباشرة، عشان ما تنتظر بعض
const appSrc = await readFile(join(dist, 'app.js'), 'utf8');
const pre = [...new Set([...appSrc.matchAll(/(?:from|import)"\.\/(chunks\/[^"]+\.js)"/g)].map(m => m[1]))]
  .concat((await readdir(join(dist, 'chunks'))).filter(f => /^home-.*\.js$/.test(f)).map(f => 'chunks/' + f)) // أغلب الزيارات تبدأ من الرئيسية
  .map(c => `<link rel="modulepreload" href="/${c}">`).join('\n');
// التصميم مضمّن في الصفحة: طلب أقل قبل أول رسم
const css = await readFile(join(dist, 'app.css'), 'utf8');
const html = (await readFile(join(root, 'src/index.html'), 'utf8'))
  .replace('<link rel="stylesheet" href="/{{CSS}}">', () => `<style>${css}</style>`)
  .replace('{{JS}}', `app.js?v=${v.js}`).replace('</head>', () => pre + '\n</head>');
await writeFile(join(dist, 'index.html'), html);

/* ---------- Service Worker ---------- */
const files = [];
async function walk(dir, base = '') {
  for (const f of await readdir(dir)) {
    const p = join(dir, f), rel = base + f;
    if ((await stat(p)).isDirectory()) await walk(p, rel + '/');
    else if (!['sw.js', '_headers', '_redirects'].includes(rel)) files.push('/' + rel);
  }
}
await walk(dist);
const assets = files.map(f => (f === '/index.html' ? '/' : f === '/app.js' ? `/app.js?v=${v.js}` : f === '/app.css' ? `/app.css?v=${v.css}` : f));
const version = createHash('sha256').update(assets.join() + v.js + v.css).digest('hex').slice(0, 12);
await writeFile(join(dist, 'sw.js'), `// Zero Pass: يخزن كل ملفات التطبيق عشان يشتغل بدون إنترنت. المُرحّل (/api) ما يتخزن أبدًا.
const CACHE = 'zp-${version}';
const ASSETS = ${JSON.stringify(assets)};
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') { e.respondWith(fetch(e.request).catch(() => caches.match('/'))); return; }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { const c = res.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return res; })));
});
`);
const size = async f => ((await stat(join(dist, f))).size / 1024).toFixed(1) + ' KB';
console.log('built:', 'app.js', await size('app.js'), '| app.css', await size('app.css'), '| files', files.length, '| sw', version);
