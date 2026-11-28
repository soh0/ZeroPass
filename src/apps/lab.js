// التجربة على جهازين: اللابتوب يشغّل بوابة الشركة وجهاز البوابة في صفحة وحدة،
// والجوال يفتح نفس الرابط ويختار "محفظة الزائر". الأجهزة تتكلم عبر غرفة العرض.
// ----------------------------------------------------------------------------
// ليش صفحة وحدة؟ داخل claude.ai الصفحة تشتغل في إطار، وفتح تبويبات جديدة منها ما يوصل للغرفة.
// والبوابة تتسجل هنا بنفس الطريقة الحقيقية (رمز لمرة وحدة من الأدمن)، والسر ما يطلع من الصفحة.
// ----------------------------------------------------------------------------
import { createBus } from '../net/bus.js';
import { inArtifact } from '../net/room.js';
import { shortCode } from '../core/proto.js';
import { html, raw, T, icon, MARK, lang, setLang, onLang, toast } from '../ui/kit.js';
import { mountPortal } from './portal.js';
import { mountGate } from './gate.js';

export async function mountLab(root, { room }) {
  root.classList.add('lab');
  const mk = role => id => { const b = createBus({ room, role, id }); b.send('hello', { role }); return b; };
  let view = 'portal', net = 'connecting', portal = null, gate = null, ck = '';
  const watcher = createBus({ room, role: 'lab', id: 'net' });

  root.innerHTML = String(html`<div class="l-wrap">
    <header class="l-bar">
      <a class="h-logo" href="#/" aria-label="Zero Pass">${MARK(26)}<b>Zero Pass</b></a>
      <p class="l-hint" data-hint></p>
      <div class="row"><span class="pill">${T(['رمز الشركة', 'Company code'])} <b class="num" dir="ltr" data-cocode>··· ··· ···</b></span><span class="pill" data-net></span><button class="iconbtn" data-a="lang" type="button" aria-label="Language">${icon('globe', 18)}</button></div>
    </header>
    <nav class="l-tabs" data-tabs aria-label="${T(['الأجهزة', 'Devices'])}"></nav>
    <main class="l-body">
      <div class="l-pane" data-pane="portal"><div class="t-portal" data-portal></div></div>
      <div class="l-pane" data-pane="gate"><div class="t-gate" data-gate></div></div>
    </main>
  </div>`);
  const q = s => root.querySelector(s);

  // رابط الجوال: فيه الغرفة وبصمة الشركة، فالجوال يثق بالشركة بدون ما يقارن الرمز
  const phoneLink = () => location.origin + location.pathname + '#/wallet?room=' + room + (ck ? '&ck=' + ck : '');
  function paint() {
    // الشريط بنفس الشكل والحجم من أول رسم، عشان الصفحة ما تنزاح لما توصل بصمة الشركة
    q('[data-hint]').innerHTML = String(html`${icon('phone', 18)}<span>${inArtifact()
      ? T(['على جوالك: افتح نفس الرابط واختر «محفظة الزائر».', 'On your phone: open this same link and pick “Visitor wallet”.'])
      : T(['على جوالك: افتح رابط المحفظة (الغرفة {r}).', 'On your phone: open the wallet link (room {r}).'], { r: room })}</span>${inArtifact() ? '' : html`<button class="btn ghost sm" data-a="copyPhone" type="button" ${ck ? '' : raw('disabled')}>${icon('copy', 16)}${T(['انسخ رابط الجوال', 'Copy phone link'])}</button>`}`);
    const n = q('[data-net]');
    n.className = 'pill ' + (net === 'online' ? 'ok' : net === 'offline' ? 'warn' : '');
    n.textContent = { online: T(['الغرفة متصلة', 'Room online']), offline: T(['الغرفة غير متاحة: الجوال ما راح يوصل', 'Room unavailable: the phone cannot connect']), connecting: T(['جاري الاتصال', 'Connecting']) }[net] || '';
    q('[data-tabs]').innerHTML = String(html`${[['portal', ['بوابة الشركة', 'Company portal'], 'building'], ['gate', ['جهاز البوابة', 'Gate kiosk'], 'gate']].map(([k, t, ic]) => html`<button type="button" data-a="view" data-v="${k}" class="${view === k ? 'on' : ''}" aria-pressed="${view === k}">${icon(ic, 17)}${T(t)}</button>`)}`);
    root.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('show', p.dataset.pane === view));
  }

  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'view') { view = a.dataset.v; paint(); }
    if (a.dataset.a === 'lang') setLang(lang() === 'ar' ? 'en' : 'ar');
    if (a.dataset.a === 'copyPhone') navigator.clipboard?.writeText(phoneLink()).then(() => toast(T(['انتسخ رابط الجوال', 'Phone link copied']), 'ok'), () => {});
  });
  watcher.onStatus(s => { net = s; paint(); });
  const offLang = onLang(paint);
  paint();

  portal = await mountPortal(q('[data-portal]'), { makeBus: mk('company'), ns: 'lab-company', embedded: true });
  // البوابة تتسجل برمز لمرة وحدة من الأدمن، داخل نفس الصفحة
  ck = portal.co.tp; paint();
  q('[data-cocode]').textContent = shortCode(ck);
  const pr = await portal.pairGate('RUH');
  gate = await mountGate(q('[data-gate]'), { makeBus: mk('gate'), ns: 'lab-gate', embedded: true, pair: pr.ok ? pr.secret : null, ck: portal.co.tp, showScenarios: true });

  return { destroy() { offLang(); watcher.close(); portal?.destroy?.(); gate?.destroy?.(); } };
}
