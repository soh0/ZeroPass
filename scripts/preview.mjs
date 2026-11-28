// نسخة معاينة في ملف HTML واحد (الكود والتصميم والخطوط مضمّنة)، للعرض بدون استضافة.
// الجولة والأجهزة على نفس المتصفح تشتغل كاملة. الكاميرا والربط بين أجهزة مختلفة يحتاجون النشر على Netlify.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-preview');
await mkdir(out, { recursive: true });

const js = await build({
  entryPoints: [join(root, 'src/main.js')], bundle: true, minify: true, format: 'esm', write: false,
  target: ['es2021', 'safari15'], legalComments: 'none', define: { 'globalThis.ZP_PREVIEW': 'true' }
});
const css = await build({ entryPoints: [join(root, 'src/styles.css')], bundle: true, minify: true, write: false, outfile: 'x.css' });

// الخطوط كـ data URI
const fontCss = await readFile(join(root, 'dist/app.css'), 'utf8').then(s => s.split('@font-face').slice(1).map(f => '@font-face' + f.split('}')[0] + '}'));
let fonts = '';
for (const f of fontCss) {
  const file = f.match(/url\(fonts\/([^)]+)\)/)[1];
  const b64 = (await readFile(join(root, 'dist/fonts', file))).toString('base64');
  fonts += f.replace(`url(fonts/${file})`, `url(data:font/woff2;base64,${b64})`);
}

const html = `<title>Zero Pass</title>
<meta name="theme-color" content="#0e1112">
<style>${fonts}${css.outputFiles[0].text}</style>
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><filter id="noise"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="3"/><feDisplacementMap in="SourceGraphic" scale="14"/></filter></svg>
<div id="app"></div>
<script type="module">${js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>
`;
await writeFile(join(out, 'zero-pass-preview.html'), html);
console.log('preview:', (html.length / 1024).toFixed(0) + ' KB');
