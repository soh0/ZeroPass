// الموجّه: كل دور له رابط خاص، والغرفة (room) تربط الأجهزة ببعض
import { createBus, ROOM_RE } from './net/bus.js';
import { inArtifact } from './net/room.js';
import { applyLang, lensOn, setLens, T, toast, session } from './ui/kit.js';
// كل شاشة تنحمّل لما تنفتح فقط
const load = {
  home: () => import('./apps/home.js'), wallet: () => import('./apps/wallet.js'), portal: () => import('./apps/portal.js'),
  gate: () => import('./apps/gate.js'), present: () => import('./apps/present.js'), tour: () => import('./apps/tour.js'),
  lab: () => import('./apps/lab.js')
};

applyLang();
setLens(lensOn());

let current = null;
let seq = 0;

async function route() {
  const my = ++seq;
  try { current?.destroy?.(); } catch (e) {}
  current = null;
  const [rawPath, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const path = rawPath || 'home';
  const params = new URLSearchParams(qs || '');
  // سر تسجيل البوابة يُستخدم مرة وحدة: نشيله من شريط العنوان فورًا عشان ما يبقى في السجل
  const pairSecret = params.get('pair');
  if (pairSecret) { params.delete('pair'); history.replaceState(null, '', '#/' + rawPath + (params.toString() ? '?' + params : '')); }
  const ck = params.get('ck') || null; // بصمة مفتاح الشركة من رابط الانضمام
  let room = (params.get('room') || '').toUpperCase();
  if (!ROOM_RE.test(room)) room = '';
  if (room) session.set('zp.room', room);
  else if (['wallet', 'portal', 'gate', 'lab'].includes(path)) room = session.get('zp.room') || '';
  // داخل claude.ai: كل اللي فاتحين الصفحة في غرفة وحدة افتراضية، فالجوال ما يحتاج يكتب رمز
  if (!room && inArtifact() && ['wallet', 'portal', 'gate', 'lab'].includes(path)) room = 'LIVE';
  if (!room && path === 'lab') room = 'LAB' + Math.floor(1000 + Math.random() * 9000);

  const old = document.getElementById('app');
  // الصفحات اللي ما عندها <main> خاص فيها تاخذ الحاوية نفسها كـ main
  const app = document.createElement(['wallet', 'home', 'present'].includes(path) ? 'main' : 'div');
  app.id = 'app';
  old.replaceWith(app);
  document.body.dataset.route = path;
  window.scrollTo(0, 0);

  const makeBus = role => id => {
    const b = createBus({ room, role, id });
    b.send('hello', { role });
    return b;
  };
  let m;
  try {
    const mod = await (load[path] || load.home)();
    if (my !== seq) return;
    if (path === 'wallet') m = await mod.mountWallet(app, { makeBus: makeBus('wallet'), ck });
    else if (path === 'portal') m = await mod.mountPortal(app, { makeBus: makeBus('company') });
    else if (path === 'gate') m = await mod.mountGate(app, { makeBus: makeBus('gate'), pair: pairSecret, ck, showScenarios: params.get('demo') === '1' });
    else if (path === 'present') m = mod.mountPresent(app, { room });
    else if (path === 'tour') m = await mod.mountTour(app);
    else if (path === 'lab') m = await mod.mountLab(app, { room });
    else m = mod.mountHome(app);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="fatal"><h1>${T(['صار خطأ غير متوقع', 'Something went wrong'])}</h1><p>${String(e.message || e).replace(/</g, '&lt;')}</p><a class="btn primary" href="#/">${T(['الرئيسية', 'Home'])}</a></div>`;
  }
  if (my !== seq) { m?.destroy?.(); return; }
  current = m;
  document.title = { wallet: 'Zero Pass · ' + T(['المحفظة', 'Wallet']), portal: T(['مجموعة رواسي', 'Rawasi Group']) + ' · Zero Pass', gate: 'Zero Pass · ' + T(['البوابة', 'Gate']), present: 'Zero Pass · ' + T(['العرض', 'Present']), tour: 'Zero Pass · ' + T(['الجولة', 'Tour']), lab: 'Zero Pass · ' + T(['التجربة', 'Try it']) }[path] || 'Zero Pass';
}

if (!globalThis.crypto?.subtle) {
  document.getElementById('app').innerHTML = '<div class="fatal"><h1>Zero Pass</h1><p>يحتاج متصفح حديث واتصال آمن (https). Needs a modern browser over https.</p></div>';
} else {
  window.addEventListener('hashchange', route);
  route();
}

if (!globalThis.ZP_PREVIEW && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
window.addEventListener('online', () => toast(T(['رجع الاتصال', 'Back online']), 'ok'));
