// وضع المقدّم: غرفة عرض، رمز انضمام للحضور، وأزرار سيناريوهات الغش
// ----------------------------------------------------------------------------
// رمز الانضمام يحمل بصمة مفتاح الشركة (ck)، فمحفظة الحاضر تتأكد إنها تكلم الشركة الصحيحة.
// المقدّم ياخذ البصمة من بوابة الشركة المفتوحة على نفس الجهاز (رسالة محلية موثوقة).
// ----------------------------------------------------------------------------
import { createBus } from '../net/bus.js';
import { randomCode } from '../core/crypto.js';
import { verifyTrust, shortCode } from '../core/proto.js';
import { html, T, icon, MARK, qrSvg, fmtNum, lang, setLang, onLang, toast, lensOn, setLens, session } from '../ui/kit.js';
import { SCENARIOS } from './gate.js';

const SCRIPT = [
  ['الفكرة: هويتك معك في جوالك. توثّق مرة، وأي جهة تتحقق منك بدون ما تخزّن بياناتك. نبدأ بدخول الزوار والمقاولين.', 'The idea: your ID lives on your phone. Verify once, and any organisation can check you without storing your data. We start with visitors and contractors.'],
  ['امسحوا الرمز وافتحوا المحفظة. التوثيق عبر نفاذ مرة وحدة، والمفتاح يتولد داخل جوالكم.', 'Scan the code and open the wallet. Verify once with Nafath; the key is created inside your phone.'],
  ['اطلبوا تصريح دخول. أنتم تختارون وش يوصل، والطلب ينقفل مشفّر للشركة فقط.', 'Request an entry pass. You choose what is shared, and the request is encrypted for the company only.'],
  ['أقبل الطلب من بوابة الشركة. النظام تحقق من ختم نفاذ وإثبات العمل آليًا.', 'I approve from the company portal. Nafath’s seal and the employment proof were checked automatically.'],
  ['اعرضوا الرمز للكاميرا. البوابة تفحصه، والشركة تتأكد إنه ما انستخدم، والحارس يطابق الاسم ويأكد الدخول.', 'Show the code to the camera. The gate checks it, the company confirms it was not used, and the guard matches the name and confirms entry.'],
  ['الحين نحاول نغش: تزوير، نسخ، لقطة شاشة، نفس الرمز في بوابة ثانية، إلغاء. كلها ترتد.', 'Now we try to cheat: forgery, copying, screenshots, the same code at another gate, revocation. All bounce.'],
  ['اللوحة تعرف مين داخل فعلًا ومين حالته غير مؤكدة، وما فيها صورة هوية وحدة.', 'The dashboard knows who is really inside and whose status is unknown, with no ID photo at all.'],
  ['الخلاصة: الشركة ما خزّنت رقم هوية ولا صورة. اللي ما عندها ما يتسرّب منها، وما عليها غرامة عليه.', 'The takeaway: the company stored no ID number and no photo. What it never held cannot leak, and cannot be fined.']
];

export function mountPresent(root, { room: given }) {
  root.classList.add('present');
  let room = given || session.get('zp.room') || randomCode(5);
  session.set('zp.room', room);
  let bus = null;
  const wallets = new Map();
  let net = 'connecting';
  let ck = null; // بصمة مفتاح الشركة

  function connect() {
    bus && bus.close();
    wallets.clear();
    bus = createBus({ room, role: 'presenter', id: 'p' });
    bus.on('hello', (d, m) => { if (m.fromRole === 'wallet') { wallets.set(m.from, Date.now()); paint(); } });
    bus.on('*', (d, m) => { if (m.fromRole === 'wallet') { wallets.set(m.from, Date.now()); paint(); } });
    bus.onStatus(s => { net = s; paint(); });
    // البصمة نثق فيها فقط لو جات من بوابة الشركة على نفس الجهاز
    bus.on('trust', async (d, m) => {
      if ((m.via !== 'local' && m.via !== 'admin') || ck) return;
      const t = await verifyTrust(d.jws, null);
      if (t.ok) { ck = t.tp; render(); }
    });
    bus.send('trust-req', {}, 'company');
  }
  const base = () => location.origin + location.pathname;
  const link = r => `${base()}#/${r}?room=${room}${r === 'wallet' && ck ? '&ck=' + ck : ''}`;

  function render() {
    const join = link('wallet');
    root.innerHTML = String(html`<div class="pr-wrap">
      <header class="pr-top"><a class="h-logo" href="#/">${MARK(28)}<b>Zero Pass</b></a>
        <div class="row"><span class="pill" data-net></span><button class="btn ghost sm" data-a="lang" type="button">${icon('globe', 16)}${lang() === 'ar' ? 'English' : 'العربية'}</button></div></header>
      <section class="pr-join">
        <div class="pr-qr">${qrSvg(join, { ecc: 'M', size: 320 })}</div>
        <div class="pr-join-t">
          <h1>${T(['امسح بجوالك وجرّب بنفسك', 'Scan with your phone and try it yourself'])}</h1>
          <p class="lead">${T(['تفتح محفظة Zero Pass وتنضم لهذا العرض.', 'Opens the Zero Pass wallet and joins this session.'])}</p>
          <p class="room">${T(['رمز الغرفة', 'Room code'])} <b dir="ltr">${room}</b></p>
          ${ck ? html`<p class="room">${T(['رمز الشركة', 'Company code'])} <b class="num" dir="ltr" data-cocode>${shortCode(ck)}</b></p><p class="small muted">${T(['لو أحد فتح الرابط بدون ما يمسح الرمز، جواله يطلب منه يقارن رمز الشركة.', 'Anyone who opens the link without scanning is asked to compare the company code.'])}</p>` : html`<p class="note warn">${icon('info', 16)}<span>${T(['افتح بوابة الشركة أول (الزر تحت). بعدها يتحدث الرمز ويحمل بصمة الشركة، والمحافظ تقدر ترسل.', 'Open the company portal first (button below). The code then updates with the company fingerprint so wallets can send.'])}</span></p>`}
          <p class="muted" data-count></p>
          <div class="row wrap">
            <a class="btn primary" href="${link('portal')}" target="_blank" rel="noopener">${icon('building', 18)}${T(['افتح بوابة الشركة', 'Open company portal'])}</a>
            <button class="btn ghost" data-a="gate" type="button">${icon('gate', 18)}${T(['افتح جهاز البوابة', 'Open gate kiosk'])}</button>
            <button class="btn ghost" data-a="copy" type="button">${icon('copy', 18)}${T(['انسخ رابط الانضمام', 'Copy join link'])}</button>
          </div>
        </div>
      </section>
      <section class="pr-grid">
        <div class="p-card">
          <h2>${T(['محاولات الغش', 'Cheat attempts'])}</h2>
          <p class="small muted">${T(['الزر يجهّز البوابة، وبعدها يعرض الزائر رمزه عادي.', 'The button primes the gate; then the visitor shows their code as usual.'])}</p>
          <div class="scen-grid">${SCENARIOS.map(s => html`<button type="button" class="scen" data-a="scen" data-k="${s.k}">${icon(s.ic, 18)}<span><b>${T(s.t)}</b><small>${T(s.d)}</small></span></button>`)}
            <button type="button" class="scen" data-a="scen" data-k="offline">${icon('wifioff', 18)}<span><b>${T(['البوابة بدون إنترنت', 'Gate offline'])}</b><small>${T(['تتحقق عادي', 'Still verifies'])}</small></span></button>
            <button type="button" class="scen ghost" data-a="scen" data-k="clear">${icon('reset', 18)}<span><b>${T(['رجّع كل شي', 'Reset all'])}</b></span></button></div>
        </div>
        <div class="p-card">
          <h2>${T(['نقاط الحديث (90 ثانية)', 'Talking points (90 seconds)'])}</h2>
          <ol class="script">${SCRIPT.map(s => html`<li>${T(s)}</li>`)}</ol>
          <div class="row wrap"><button class="btn ghost sm" data-a="newRoom" type="button">${icon('reset', 16)}${T(['غرفة جديدة', 'New room'])}</button><button class="btn ghost sm" data-a="lens" type="button">${icon('lens', 16)}${lensOn() ? T(['أخفِ العدسة التقنية', 'Hide tech lens']) : T(['العدسة التقنية', 'Tech lens'])}</button></div>
        </div>
      </section>
    </div>`);
    paint();
  }
  function paint() {
    const c = root.querySelector('[data-count]');
    const n = root.querySelector('[data-net]');
    if (c) c.textContent = T(['محافظ انضمت: {n}', 'Wallets joined: {n}'], { n: fmtNum(wallets.size) });
    if (n) { n.className = 'pill ' + (net === 'offline' ? 'warn' : 'ok'); n.textContent = { online: T(['المُرحّل متصل', 'Relay online']), offline: T(['المُرحّل غير متاح: جوالات الحضور ما راح توصل. انشر الموقع عن طريق Git أو netlify deploy (مو السحب والإفلات)', 'Relay unavailable: audience phones cannot connect. Deploy via Git or netlify deploy (not drag-and-drop)']), connecting: T(['جاري الاتصال', 'Connecting']) }[net] || ''; }
  }
  /**
   * يفتح جهاز بوابة مسجّل بضغطة وحدة: يطلب من بوابة الشركة (المفتوحة في نفس المتصفح) رمز تسجيل
   * عبر BroadcastChannel فقط، ويفتح البوابة به. لو بوابة الشركة مو مفتوحة، يقول للمقدّم وش يسوي.
   */
  async function openGate() {
    const w = window.open('about:blank', '_blank'); // نفتح النافذة قبل أي انتظار عشان ما يمنعها المتصفح
    const ref = randomCode(8);
    const got = await new Promise(res => {
      const t = setTimeout(() => { off(); res(null); }, 3000);
      const off = bus.on('pair-link', (d, m) => { if (m.via === 'local' && d.ref === ref) { clearTimeout(t); off(); res(d); } });
      bus.send('pair-ask', { ref, branch: 'RUH' }, 'company', { local: true });
    });
    if (!got || !got.ok || !got.secret) {
      if (w) w.close();
      toast(T(['افتح بوابة الشركة أول (الزر الأخضر) في نفس المتصفح، وبعدها افتح جهاز البوابة', 'Open the company portal first (green button) in this same browser, then the gate']), 'bad');
      return;
    }
    const url = `${base()}#/gate?room=${room}&pair=${got.secret}&ck=${got.ck}&demo=1`;
    if (w && !w.closed) {
      try { w.opener = null; w.location.replace(url); return; } catch (e) { try { w.close(); } catch (e2) {} }
    }
    // المتصفح منع النافذة المنبثقة: بعد الانتظار ما نقدر نفتحها تلقائيًا، فنعرض رابط يضغطه المقدّم بنفسه
    showGateLink(url);
  }
  function showGateLink(url) {
    root.querySelector('[data-gatelink]')?.remove();
    const box = document.createElement('p');
    box.className = 'note warn';
    box.dataset.gatelink = '';
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.className = 'btn primary sm';
    a.textContent = T(['افتح جهاز البوابة من هنا', 'Open the gate kiosk here']);
    a.addEventListener('click', () => setTimeout(() => box.remove(), 0)); // الرابط لمرة وحدة
    box.append(T(['المتصفح منع فتح نافذة جديدة. اضغط الرابط: ', 'The browser blocked the new window. Click the link: ']), a);
    root.querySelector('[data-a="gate"]')?.closest('.row')?.after(box);
  }
  /**
   * زر سيناريو: يُطلب من بوابة الشركة على نفس المتصفح فقط (محلي)، وهي تنفّذ وتبثّه موقّعًا
   * للبوابات والمحافظ. لو بوابة الشركة مو مفتوحة، نقول للمقدّم.
   */
  async function runScenario(kind) {
    const ref = randomCode(8);
    const ok = await new Promise(res => {
      const t = setTimeout(() => { off(); res(false); }, 2500);
      const off = bus.on('scenario-ok', (d, m) => { if (m.via === 'local' && d.ref === ref) { clearTimeout(t); off(); res(d.ok); } });
      bus.send('scenario-req', { kind, ref }, 'company', { local: true });
    });
    const s = SCENARIOS.find(x => x.k === kind);
    if (!ok) toast(T(['افتح بوابة الشركة أول (الزر الأخضر)، وبعدها جرّب', 'Open the company portal first (green button), then try again']), 'bad');
    else toast(s ? T(['جاهز: {s}', 'Ready: {s}'], { s: T(s.t) }) : T(['تم', 'Done']), 'info');
  }
  root.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const k = a.dataset.a;
    if (k === 'lang') setLang(lang() === 'ar' ? 'en' : 'ar');
    if (k === 'lens') { setLens(!lensOn()); render(); }
    if (k === 'copy') { try { await navigator.clipboard.writeText(link('wallet')); toast(T(['انتسخ الرابط', 'Link copied']), 'ok'); } catch (err) {} }
    if (k === 'newRoom') { room = randomCode(5); session.set('zp.room', room); history.replaceState(null, '', '#/present?room=' + room); connect(); render(); }
    if (k === 'gate') openGate();
    if (k === 'scen') runScenario(a.dataset.k);
  });
  const off = onLang(render);
  connect();
  render();
  return { destroy() { off(); bus.close(); } };
}
