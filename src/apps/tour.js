// الجولة على جهاز واحد: الجوال والشركة والبوابة جنب بعض، مع سرد وتشغيل تلقائي
import { createBus } from '../net/bus.js';
import * as db from '../state/db.js';
import { mountWallet } from './wallet.js';
import { mountPortal } from './portal.js';
import { mountGate } from './gate.js';
import { html, raw, T, icon, MARK, sleep, lang, setLang, onLang, lensOn, setLens, onLensChange, isMuted, setMuted, fmtNum, vt, PERSON } from '../ui/kit.js';

const STEPS = [
  { k: 'id', name: ['الهوية', 'Identity'], dev: 'phone', t: ['الزائر يوثّق هويته مرة وحدة', 'The visitor verifies once'], p: ['خالد يفتح محفظة Zero Pass ويثبت هويته عبر نفاذ. الجوال ينشئ مفتاح سري خاص فيه، ما يطلع منه أبدًا.', 'Khalid opens the Zero Pass wallet and verifies with Nafath. The phone creates a private key that never leaves it.'], d: ['اختر الرقم المطابق في نافذة نفاذ.', 'Pick the matching number in the Nafath panel.'] },
  { k: 'req', name: ['الطلب', 'Request'], dev: 'phone', t: ['يطلب تصريح، ويقرر وش يوصل', 'He requests a pass and chooses what is shared'], p: ['يختار الفرع وسبب الزيارة، ويشوف بالضبط وش بيوصل للشركة. رقم الهوية وتاريخ الميلاد ما يطلعون من جواله.', 'He picks the branch and purpose, and sees exactly what the company receives. His ID number and birth date stay on the phone.'], d: ['اضغط «اطلب تصريح دخول».', 'Tap “Request an entry pass”.'] },
  { k: 'co', name: ['الشركة', 'Company'], dev: 'portal', t: ['الشركة تتحقق آليًا وتقرر', 'The company verifies automatically and decides'], p: ['النظام تأكد من ختم نفاذ، وإن الطلب من صاحب الهوية نفسه، وإن إثبات العمل ساري. الموظف يحدد المكان والمدة.', 'The system checked Nafath’s seal, that the sender owns the identity, and that the employment proof is valid. Staff set the area and duration.'], d: ['اضغط «اقبل وأصدر التصريح».', 'Click “Approve and issue pass”.'] },
  { k: 'pass', name: ['التصريح', 'Pass'], dev: 'phone', t: ['التصريح وصل مختوم', 'The sealed pass arrives'], p: ['الشركة ختمته بمفتاحها. فيه الفرع والمكان والوقت، وما فيه اسم ولا رقم هوية.', 'The company sealed it with its key. It holds the branch, area and time, and no name or ID number.'], d: ['اضغط «اعرض الرمز للبوابة».', 'Tap “Show code at the gate”.'] },
  { k: 'gate', name: ['البوابة', 'Gate'], dev: 'gate', t: ['البوابة تفحص، والشركة تتأكد، والحارس يطابق', 'The gate checks, the company confirms, the guard matches'], p: ['البوابة تفحص الختم والجوال والحداثة. الشركة تتأكد إن الرمز ما انستخدم في أي بوابة، وترسل الاسم مشفّر لتابلت الحارس. الحارس يطابقه مع الهوية بعينه ويأكد الدخول.', 'The gate checks the seal, the phone and freshness. The company confirms the code was not used at any gate and sends the name, encrypted, to the guard tablet. The guard matches it with the ID by eye and confirms entry.'], d: ['اضغط «قرّب من البوابة»، ثم «الهوية مطابقة: دخل». بعدها جرّب محاولات الغش.', 'Tap “Tap on the gate”, then “ID matches: admitted”. Then try the cheat attempts.'] },
  { k: 'log', name: ['السجل', 'Log'], dev: 'portal', t: ['سجل دقيق بدون صورة هوية', 'An accurate log without one ID photo'], p: ['المسح وحده ما يسجّل دخول. اللوحة تعرف مين داخل فعلًا، وكل محاولة غش مسجّلة. الأسماء تنحذف تلقائيًا بعد 30 يوم.', 'A scan alone is not an entry. The dashboard knows who is really inside, and every cheat attempt is logged. Names are deleted after 30 days.'], d: ['جرّب «قدّم الزمن 31 يوم»، أو ابدأ من جديد.', 'Try “jump 31 days ahead”, or start over.'] },
  { k: 'sum', name: ['الخلاصة', 'Summary'], dev: 'portal', t: ['وش صار فعليًا؟', 'What actually happened'], p: ['الأرقام هنا محسوبة من هذا العرض نفسه، مو كلام تسويق.', 'These numbers come from this very demo, not from a brochure.'], d: ['ابدأ من جديد، أو جرّبه على جهازين.', 'Start over, or try it on two devices.'] }
];
const DEV = { phone: ['جوال الزائر', 'Visitor phone', 'phone'], portal: ['بوابة الشركة', 'Company portal', 'building'], gate: ['جهاز البوابة', 'Gate kiosk', 'gate'] };

export async function mountTour(root) {
  root.classList.add('tour');
  const mk = role => id => createBus({ room: 'TOUR', role, id, local: true });
  let step = 0, playing = false, token = 0, view = 'phone', gateDone = false, acting = false;
  let tapAt = 0, admitAt = 0; // للخلاصة: من لمسة الجوال إلى تأكيد الحارس
  let wallet, portal, gate;
  const narrow = () => matchMedia('(max-width: 960px)').matches;

  root.innerHTML = String(html`<div class="t-wrap">
    <header class="t-bar">
      <a class="h-logo" href="#/" aria-label="Zero Pass">${MARK(26)}<b>Zero Pass</b></a>
      <ol class="t-steps" data-steps></ol>
      <div class="t-ctl" data-ctl></div>
    </header>
    <section class="t-say" data-say aria-live="polite" aria-label="الشرح"></section>
    <nav class="t-switch" data-switch aria-label="${T(['الأجهزة', 'Devices'])}"></nav>
    <main class="t-body" data-body>
      <div class="t-stage">
        <div class="t-stage-tabs" data-stagetabs></div>
        <div class="t-pane" data-pane="portal"><div class="t-portal" data-portal></div></div>
        <div class="t-pane" data-pane="gate"><div class="t-gate" data-gate></div></div>
      </div>
      <div class="t-phone" data-pane="phone"><div class="phone"><div class="phone-scr"><div class="island" aria-hidden="true"></div><div class="t-wallet" data-wallet></div></div></div></div>
    </main>
    <div class="handoff" data-handoff hidden></div>
  </div>`);
  const q = s => root.querySelector(s);

  function paintBar() {
    q('[data-steps]').innerHTML = String(html`${STEPS.map((s, i) => html`<li class="${i < step ? 'done' : i === step ? 'on' : ''}"><span class="n num">${fmtNum(i + 1)}</span><span class="t">${T(s.name)}</span></li>`)}`);
    q('[data-ctl]').innerHTML = String(html`
      <button class="btn ${playing ? 'ghost' : 'primary'} sm" data-a="play" type="button">${icon(playing ? 'pause' : 'play', 16)}${playing ? T(['إيقاف', 'Pause']) : T(['تشغيل تلقائي', 'Autoplay'])}</button>
      <button class="iconbtn" data-a="next" type="button" aria-label="${T(['الخطوة التالية', 'Next step'])}" title="${T(['الخطوة التالية', 'Next step'])}" ${acting ? raw('disabled aria-busy="true"') : ''}>${icon('next', 18)}</button>
      <button class="iconbtn ${lensOn() ? 'on' : ''}" data-a="lens" type="button" aria-pressed="${lensOn()}" aria-label="${T(['العدسة التقنية', 'Tech lens'])}" title="${T(['العدسة التقنية', 'Tech lens'])}">${icon('lens', 18)}</button>
      <button class="iconbtn" data-a="mute" type="button" aria-label="${T(['الصوت', 'Sound'])}">${icon(isMuted() ? 'mute' : 'sound', 18)}</button>
      <button class="iconbtn" data-a="lang" type="button" aria-label="Language">${icon('globe', 18)}</button>
      <button class="iconbtn" data-a="restart" type="button" aria-label="${T(['ابدأ من جديد', 'Start over'])}" title="${T(['ابدأ من جديد', 'Start over'])}">${icon('reset', 18)}</button>`);
    const s = STEPS[step];
    q('[data-say]').innerHTML = String(html`<div class="t-say-in"><p class="t-where">${icon(DEV[s.dev][2], 16)}${T(DEV[s.dev])}</p><h1>${T(s.t)}</h1><p>${T(s.p)}</p>${s.k === 'sum' ? vSummary() : ''}<p class="t-do">${icon('arrow', 16)}${T(s.d)}</p></div>`);
    q('[data-switch]').innerHTML = String(html`${Object.entries(DEV).map(([k, d]) => html`<button type="button" data-a="view" data-v="${k}" class="${view === k ? 'on' : ''}" aria-pressed="${view === k}">${icon(d[2], 18)}<span>${T(d)}</span></button>`)}`);
    q('[data-stagetabs]').innerHTML = String(html`${['portal', 'gate'].map(k => html`<button type="button" data-a="view" data-v="${k}" class="${stageView() === k ? 'on' : ''}">${icon(DEV[k][2], 17)}${T(DEV[k])}</button>`)}`);
    root.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('show', p.dataset.pane === view || (!narrow() && p.dataset.pane === 'phone') || (!narrow() && p.dataset.pane === stageView() && view === 'phone')));
  }
  /**
   * الخلاصة: كل رقم محسوب من حالة العرض الفعلية. رقم الهوية نبحث عنه في كل بيانات الشركة المحفوظة،
   * عشان نقول "صفر" ونحن متأكدين.
   */
  function vSummary() {
    const S = portal?.co.S;
    if (!S) return '';
    const idNums = JSON.stringify(S).split(PERSON.idNumber).length - 1;
    const refused = S.log.filter(l => l.kind === 'deny' || l.kind === 'mismatch').length;
    const secs = tapAt && admitAt > tapAt ? ((admitAt - tapAt) / 1000).toFixed(1) : null;
    const rows = [
      ['clock', secs ? T(['{s} ثانية', '{s} s'], { s: fmtNum(secs) }) : '—', ['من لمسة الجوال إلى تأكيد الحارس', 'from the phone tap to the guard’s confirmation']],
      ['shieldok', fmtNum(idNums), ['رقم هوية عند الشركة (فحصنا كل بياناتها)', 'ID numbers held by the company (all its data checked)']],
      ['eyeoff', fmtNum(0), ['صورة هوية: النظام ما يطلبها أصلًا', 'ID photos: the system never asks for one']],
      ['ban', fmtNum(refused), ['محاولة غش انرفضت، وكلها في السجل', 'cheat attempts refused, all in the log']],
      ['reset', T(['30 يوم', '30 days']), ['بعدها الاسم ينحذف لحاله', 'then the name deletes itself']]
    ];
    return html`<ul class="t-sum">${rows.map(([ic, v, l]) => html`<li>${icon(ic, 18)}<b class="num">${v}</b><span>${T(l)}</span></li>`)}</ul>`;
  }
  let lastStage = 'portal';
  const stageView = () => (view === 'phone' ? lastStage : view);

  async function setView(v, announce) {
    if (v === view) return;
    if (announce && narrow()) {
      const h = q('[data-handoff]');
      h.innerHTML = String(html`<div class="box"><div class="hpath"><span class="ic">${icon(DEV[view][2], 26)}</span><span class="track"></span><span class="ic on">${icon(DEV[v][2], 26)}</span></div><p>${T(['ننتقل إلى {d}', 'Switching to {d}'], { d: T(DEV[v]) })}</p></div>`);
      h.hidden = false;
      await sleep(1100);
      h.hidden = true;
    }
    if (v !== 'phone') lastStage = v;
    view = v;
    vt(paintBar);
  }
  function setStep(n) {
    step = Math.max(step, n);
    paintBar();
    const dev = STEPS[step].dev;
    if (dev === 'portal') { portal.show(step >= 5 ? 'dash' : 'inbox'); if (step === 2) portal.openLatest(); }
    setView(dev, true);
  }

  async function mountAll() {
    wallet = await mountWallet(q('[data-wallet]'), {
      makeBus: mk('wallet'), ns: 'tour-wallet', embedded: true,
      emit: (e, d) => {
        if (e === 'onboarded') setStep(1);
        if (e === 'request') setStep(2);
        if (e === 'pass') setStep(3);
        if (e === 'decision' && d.status !== 'approved') { step = 1; paintBar(); setView('phone', true); }
        if (e === 'qr') { setStep(4); }
        if (e === 'tap') { if (!tapAt) tapAt = Date.now(); if (narrow()) setView('gate', true); }
      }
    });
    portal = await mountPortal(q('[data-portal]'), { makeBus: mk('company'), ns: 'tour-company', embedded: true, emit: () => {} });
    // البوابة تتسجل بنفس الطريقة الحقيقية: رمز لمرة وحدة من الأدمن
    const pr = await portal.pairGate('RUH');
    gate = await mountGate(q('[data-gate]'), {
      makeBus: mk('gate'), ns: 'tour-gate', embedded: true, pair: pr.ok ? pr.secret : null, ck: portal.co.tp, showScenarios: true,
      emit: (e, d) => {
        if (e === 'settled' || e === 'result') gateDone = true;
        if (e === 'settled' && d?.outcome === 'admit' && !admitAt) admitAt = Date.now();
      }
    });
    if (wallet.state.W) { step = wallet.state.W.passes.length ? 3 : 1; }
    paintBar();
  }

  /* ---------- التشغيل التلقائي (حوالي 90 ثانية) ---------- */
  async function autoplay() {
    const my = ++token;
    playing = true; paintBar();
    const ok = () => playing && my === token;
    const w = async ms => { await sleep(ms); return ok(); };
    try {
      if (step === 0) { await wallet.autoOnboard(); if (!(await w(1800))) return; }
      if (step <= 1) { await wallet.autoRequest({ role: 'contractor', shareFull: true }); if (!(await w(1800))) return; }
      if (step <= 2) { await portal.autoApprove(); if (!(await w(4200))) return; }
      if (step <= 3) { await wallet.autoShowQR(); if (!(await w(2600))) return; }
      if (step <= 4) {
        wallet.autoTap(); if (!(await w(3400))) return;
        await gate.autoAdmit(); if (!(await w(4200))) return;
        for (const k of ['tamper', 'copy', 'replay', 'replay2']) {
          await gate.scenario(k);
          if (k === 'tamper' || k === 'copy') { await sleep(700); wallet.autoTap(); }
          if (!(await w(6200))) return;
        }
        wallet.closeQR();
      }
      if (step <= 5) { setStep(5); if (!(await w(6500))) return; }
      setStep(6);
    } finally {
      if (my === token) { playing = false; paintBar(); }
    }
  }
  async function next() {
    if (acting) return;
    acting = true; paintBar();
    try { await nextStep(); } finally { acting = false; paintBar(); }
  }
  async function nextStep() {
    if (step === 0) await wallet.autoOnboard();
    else if (step === 1) await wallet.autoRequest({ role: 'contractor' });
    else if (step === 2) await portal.autoApprove();
    else if (step === 3) await wallet.autoShowQR();
    else if (step === 4) {
      if (gateDone) { wallet.closeQR(); setStep(5); }
      else if (gate.view === 'match') await gate.autoAdmit();
      else wallet.autoTap();
    } else if (step === 5) setStep(6);
  }
  async function restart() {
    token++; playing = false;
    wallet?.destroy(); portal?.destroy(); gate?.destroy();
    await db.delPrefix('tour-');
    step = 0; gateDone = false; view = 'phone'; lastStage = 'portal'; tapAt = 0; admitAt = 0;
    ['wallet', 'portal', 'gate'].forEach(k => { const el = q('[data-' + k + ']'); const n = el.cloneNode(false); n.className = el.className.split(' ')[0]; el.replaceWith(n); });
    await mountAll();
  }

  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const k = a.dataset.a;
    if (k === 'play') { if (playing) { playing = false; token++; paintBar(); } else autoplay(); }
    else if (k === 'next') { playing = false; token++; next(); }
    else if (k === 'lens') setLens(!lensOn());
    else if (k === 'mute') { setMuted(!isMuted()); paintBar(); }
    else if (k === 'lang') setLang(lang() === 'ar' ? 'en' : 'ar');
    else if (k === 'restart') restart();
    else if (k === 'view') { setView(a.dataset.v); }
  });
  // أي لمسة داخل الأجهزة توقف التشغيل التلقائي
  q('[data-body]').addEventListener('pointerdown', e => { if (playing && e.isTrusted) { playing = false; token++; paintBar(); } }, true);
  const offL = onLang(paintBar), offLens = onLensChange(paintBar);
  const mq = matchMedia('(max-width: 960px)');
  mq.addEventListener?.('change', paintBar);
  paintBar();
  await mountAll();
  return { destroy() { token++; offL(); offLens(); mq.removeEventListener?.('change', paintBar); wallet?.destroy(); portal?.destroy(); gate?.destroy(); } };
}
