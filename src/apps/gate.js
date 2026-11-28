// جهاز البوابة (تابلت الحارس): الواجهة فقط
// ----------------------------------------------------------------------------
// المنطق كله في gate-client.js. هنا الشاشات:
//
//   غير مسجّل → (رمز تسجيل من الأدمن) → انتظار المسح
//   مسح → فحص محلي → سؤال الشركة → شاشة المطابقة → الحارس يأكد → تم
//                       ↘ رفض                     ↘ ما تطابق: التصريح يتعلّق
//   لو الشركة ما ردّت: شاشة "بدون اتصال" بنتيجة الفحص المحلي، والحارس يطبّق الإجراء اليدوي.
//
// ليش الحارس يطابق الاسم بعينه؟ الباركود يثبت إن فيه تصريح صالح على هذا الجوال، لكنه
// ما يثبت مين ماسك الجوال. لو أحد أرسل الرمز لشخص ثاني، الاسم على الشاشة ما يطابق هويته.
// والنظام ما يصوّر الهوية ولا يسجل رقمها: يسجل نتيجة المطابقة فقط (مطابق / غير مطابق).
// ----------------------------------------------------------------------------
import { genKey, jwsSign, b64u, nowSec } from '../core/crypto.js';
import { tamperQR, GATE_CHECKS } from '../core/creds.js';
import { createGateClient } from './gate-client.js';
import { UNDO_MS } from '../core/access.js';
import {
  html, raw, T, icon, MARK, fmtTime, fmtNum, COMPANY, bName, zName, VTYPES, sound, vibrate, toast,
  lensBlock, lang, setLang, lensOn, setLens, onLang, onLensChange, isMuted, setMuted
} from '../ui/kit.js';

/** أسماء الفحوص المحلية التسعة. */
export const CHECK_NAMES = {
  format: ['رمز Zero Pass صحيح', 'Valid Zero Pass code'],
  seal: ['ختم الشركة سليم', 'Company seal intact'],
  holder: ['الجوال صاحب التصريح', 'Phone owns the pass'],
  fresh: ['الرمز جديد (أقل من 30 ثانية)', 'Code is fresh (under 30 s)'],
  replay: ['الرمز ما انستخدم قبل', 'Code not used before'],
  branch: ['الفرع مطابق', 'Right branch'],
  time: ['ضمن وقت الزيارة', 'Within visit time'],
  schedule: ['ضمن جدول التصريح', 'Within pass schedule'],
  status: ['غير ملغى', 'Not revoked']
};
/** نص سبب الرفض كما يقرأه الحارس. يغطي الفحوص المحلية والمركزية. */
export const REASONS = {
  format: ['هذا مو رمز Zero Pass.', 'This is not a Zero Pass code.'],
  seal: ['التصريح معدّل. ختم الشركة ما يطابق محتواه.', 'The pass was altered. The company seal does not match.'],
  holder: ['هذا الجوال مو صاحب التصريح. يبدو إنه منسوخ.', 'This phone does not own the pass. It looks copied.'],
  fresh: ['الرمز قديم. يبدو إنه صورة أو لقطة شاشة.', 'The code is stale. It looks like a photo or screenshot.'],
  replay: ['هذا الرمز انستخدم قبل، في هذي البوابة أو بوابة ثانية.', 'This code was already used, here or at another gate.'],
  branch: ['التصريح لفرع ثاني.', 'This pass is for another branch.'],
  time: ['خارج وقت الزيارة المسموح.', 'Outside the allowed visit time.'],
  schedule: ['خارج أيام أو ساعات التصريح.', 'Outside the pass schedule.'],
  status: ['الشركة ألغت هذا التصريح.', 'The company revoked this pass.'],
  revoked: ['الشركة ألغت هذا التصريح.', 'The company revoked this pass.'],
  suspended: ['التصريح معلّق بعد عدم تطابق هوية سابق. يراجع المضيف.', 'This pass is suspended after an identity mismatch. The host must review it.'],
  inside: ['مسجّل داخل المبنى. لازم يسجّل خروج قبل دخول جديد.', 'Already recorded inside. Exit must be recorded before a new entry.'],
  used: ['تصريح لمرة وحدة، وانستخدم.', 'Single-entry pass, already used.'],
  'not-inside': ['ما فيه دخول مسجّل لهذا التصريح.', 'No entry is recorded for this pass.'],
  unknown: ['الشركة ما تعرف هذا التصريح.', 'The company does not know this pass.'],
  gate: ['هذي البوابة موقوفة من الأدمن.', 'This gate was deactivated by an administrator.'],
  'expired-auth': ['انتهت مهلة التأكيد. امسح الرمز مرة ثانية.', 'The confirmation window expired. Scan again.'],
  state: ['التأكيد ما عاد صالح. امسح الرمز مرة ثانية.', 'This confirmation is no longer valid. Scan again.'],
  'no-reply': ['ما وصل رد من الشركة. جرّب مرة ثانية.', 'No reply from the company. Try again.']
};
/** أزرار محاولات الغش للعرض. */
/** أقدم لمسة نقبلها من المُرحّل. اللمسة الحقيقية توصل خلال ثانية أو ثانيتين. */
const TAP_MAX_AGE_MS = 8000;

export const SCENARIOS = [
  { k: 'tamper', ic: 'doc', t: ['تزوير التصريح', 'Forge the pass'], d: ['تغيير المكان إلى "كل الأدوار"', 'Change area to “all floors”'] },
  { k: 'copy', ic: 'copy', t: ['نسخه لجوال ثاني', 'Copy to another phone'], d: ['جوال بمفتاح مختلف يعرضه', 'A phone with another key shows it'] },
  { k: 'replay', ic: 'cam', t: ['لقطة شاشة', 'Screenshot'], d: ['إعادة آخر رمز انقرأ', 'Replay the last scanned code'] },
  { k: 'replay2', ic: 'gate', t: ['نفس الرمز في بوابة ثانية', 'Same code at another gate'], d: ['الشركة ترفضه مركزيًا', 'The company refuses it centrally'] },
  { k: 'branch', ic: 'pin', t: ['فرع ثاني', 'Another branch'], d: ['البوابة في فرع غير فرع التصريح', 'Gate is at a different branch'] },
  { k: 'time', ic: 'clock', t: ['بعد 10 ساعات', '10 hours later'], d: ['تقديم ساعة البوابة', 'Move the gate clock forward'] },
  { k: 'revoke', ic: 'ban', t: ['الشركة تلغيه', 'Company revokes it'], d: ['إلغاء فوري من لوحة الشركة', 'Instant revoke from the dashboard'] },
  { k: 'emp-expired', ic: 'doc', t: ['إثبات عمل منتهي', 'Expired employment proof'], d: ['يظهر في صندوق الطلبات', 'Shows up in the request inbox'] }
];

/**
 * @param {HTMLElement} root
 * @param {object} o
 * @param {Function} o.makeBus      يصنع ناقل الرسائل لهذا الجهاز
 * @param {string}  [o.ns]          بادئة التخزين
 * @param {boolean} [o.embedded]    داخل الجولة
 * @param {string}  [o.pair]        سر التسجيل من رابط الأدمن (يُستخدم مرة وحدة)
 * @param {string}  [o.ck]          بصمة مفتاح الشركة من نفس الرابط
 * @param {boolean} [o.showScenarios]
 * @param {Function} [o.emit]       أحداث للجولة
 */
export async function mountGate(root, { makeBus, ns = 'gate', embedded = false, pair = null, ck = null, showScenarios = false, emit = () => {} }) {
  const bus = makeBus('g-' + b64u.enc(crypto.getRandomValues(new Uint8Array(3))));
  const U = { view: 'idle', mode: 'in', cam: 'off', camErr: '', settings: false, pasting: false, nextAttack: null, clock: 0, simBranch: null, pairing: false, pairErr: '', res: null, last: null, lastDone: null };
  let busy = false, lastCode = '', lastCodeAt = 0, resTimer = null, stream = null, scanLoop = null, tick = null;
  const client = await createGateClient({ bus, ns, onChange: () => { paintTop(); if (U.view === 'idle' || U.view === 'unpaired') render(); } });
  root.classList.add('gate');
  if (embedded) root.classList.add('embedded');

  // محاكاة NFC: نفس التحقق بالضبط. نتجاهل أي لمسة انرسلت قبل ما تنفتح هذي البوابة (مثلاً بعد
  // إعادة تحميل الصفحة) أو أقدم من 8 ثواني، وإلا البوابة تنشغل بلمسة قديمة وتضيع اللمسة الحقيقية.
  // العمر يحسبه المُرحّل بساعته، فما يتأثر بفرق الساعات بين الأجهزة.
  const openedAt = Date.now();
  bus.on('tap', (d, m) => {
    const age = m.age || 0;
    if (age <= TAP_MAX_AGE_MS && Date.now() - age >= openedAt) handle(d.qr, 'tap');
  });
  // سيناريو العرض يُطبّق فقط على بوابة العرض (demo=1)، وفقط لو موقّع من الشركة
  bus.on('scenario', async d => {
    if (!showScenarios) return;
    const b = await client.openScenario(d?.jws);
    if (b) scenario(b.kind, true);
  });
  if (!client.paired) U.view = 'unpaired';

  /* ---------- التسجيل ---------- */
  async function doPair(secret, fp) {
    U.pairing = true; U.pairErr = ''; render();
    const r = await client.pair(secret, fp);
    U.pairing = false;
    if (r.ok) { U.view = 'idle'; if (!embedded) toast(T(['تسجّلت البوابة في {b}', 'Gate registered at {b}'], { b: bName(r.branch) }), 'ok'); emit('paired', r); }
    else U.pairErr = T({
      timeout: ['ما ردّت الشركة. تأكد إن بوابة الشركة مفتوحة في نفس الغرفة.', 'The company did not reply. Make sure the company portal is open in the same room.'],
      used: ['هذا الرمز انستخدم قبل. اطلب رمز جديد من الأدمن.', 'This code was already used. Ask the administrator for a new one.'],
      expired: ['انتهت صلاحية الرمز (10 دقائق). اطلب رمز جديد.', 'The code expired (10 minutes). Ask for a new one.'],
      unknown: ['الشركة ما تعرف هذا الرمز.', 'The company does not recognise this code.'],
      mac: ['الرمز غير صحيح.', 'The code is not valid.'],
      'trust-pin': ['مفتاح الشركة ما يطابق البصمة في الرابط. لا تكمل.', 'The company key does not match the fingerprint in the link. Do not continue.']
    }[r.reason] || ['ما تم التسجيل.', 'Registration failed.']);
    render();
  }
  function parsePairLink(s) {
    try {
      const u = new URL(s.trim());
      const q = new URLSearchParams((u.hash.split('?')[1]) || u.search);
      return { secret: q.get('pair'), ck: q.get('ck') };
    } catch (e) { return { secret: s.trim(), ck: null }; }
  }

  /* ---------- المسح ---------- */
  async function handle(code, via) {
    if (busy || U.view !== 'idle' || !client.paired) return;
    if (code === lastCode && Date.now() - lastCodeAt < 6000 && via === 'cam') return;
    busy = true;
    try {
      let input = code;
      const atk = U.nextAttack; U.nextAttack = null;
      if (atk === 'tamper') { try { input = tamperQR(code, { z: 'ALL' }); } catch (e) {} }
      if (atk === 'copy') input = await copyAttack(code);
      lastCode = code; lastCodeAt = Date.now();
      if (!atk) U.last = { code, at: Date.now() };
      await check(input, atk, U.mode);
    } finally { busy = false; }
  }

  /** الفحص المحلي ثم السؤال المركزي. */
  async function check(input, atk, mode, { skipLocal = false } = {}) {
    const nowMs = Date.now() + U.clock;
    const v = skipLocal ? null : await client.verifyLocal(input, { nowMs, branch: U.simBranch || client.branch });
    client.save();
    // للخروج ما يهم الوقت والإلغاء: المهم إن الجوال صاحب التصريح والرمز جديد
    const need = mode === 'in' ? GATE_CHECKS : ['format', 'seal', 'holder', 'fresh', 'replay', 'branch'];
    const localFail = v ? need.find(k => !v.res[k]) : null;
    if (localFail) {
      client.reportAttempt({ jti: v.claims?.jti, reason: localFail, ms: +v.ms.toFixed(1), mode });
      emit('result', { ok: false, reason: localFail });
      return show({ kind: 'deny', reason: localFail, v, atk });
    }
    U.view = 'checking'; U.res = { v, atk }; render();
    const a = await client.authorize(input, mode);
    if (a.offline) return show({ kind: 'offline', v, atk, code: input, mode });
    if (!a.ok) { emit('result', { ok: false, reason: a.reason }); return show({ kind: 'deny', reason: a.reason, v, atk, central: true }); }
    sound('notify'); vibrate(30);
    emit('authorized', a);
    show({ kind: 'match', a, v, atk }, false);
  }

  async function copyAttack(code) {
    try {
      const p = code.split('.');
      const k = await genKey();
      const kb = await jwsSign(k.privateKey, { typ: 'zp-kb' }, { p: b64u.decJSON(p[1]).jti, ts: nowSec(), a: 'zp-gate' });
      const q = kb.split('.');
      return [p[0], p[1], p[2], q[1], q[2]].join('.');
    } catch (e) { return code; }
  }

  function show(res, autoReturn = true) {
    U.view = res.kind; U.res = res;
    if (res.kind === 'deny') { sound('bad'); vibrate([80, 60, 80]); }
    if (res.kind === 'done') { sound('ok'); vibrate(40); }
    if (res.kind === 'offline') { sound('notify'); vibrate([30, 30, 30]); }
    render();
    clearTimeout(resTimer);
    if (autoReturn && res.kind !== 'offline') resTimer = setTimeout(idle, res.kind === 'done' ? 8000 : embedded ? 5200 : 4500);
  }
  function idle() { clearTimeout(resTimer); U.view = client.paired ? 'idle' : 'unpaired'; U.res = null; render(); }

  /* ---------- قرار الحارس ---------- */
  async function decide(outcome, reason) {
    const a = U.res?.a;
    if (!a || U.deciding) return;
    U.deciding = true; render();
    try {
      const r = await client.settle(a.aid, outcome, reason);
      emit('settled', { outcome, ...r });
      if (outcome === 'admit') {
        if (r.ok) { U.lastDone = { aid: a.aid, name: a.name, at: Date.now(), mode: a.mode }; show({ kind: 'done', a }); }
        else show({ kind: 'deny', reason: r.reason, central: true, atConfirm: true });
      } else if (outcome === 'mismatch') show({ kind: 'deny', reason: 'mismatch-done', central: true });
      else idle();
    } finally { U.deciding = false; }
  }
  async function manual(outcome) {
    const r = U.res;
    if (!r || r.kind !== 'offline') return;
    await client.offlineEntry({ qr: r.code, outcome, mode: r.mode });
    toast(outcome === 'admit' ? T(['انحفظ الدخول اليدوي، وبيوصل الشركة أول ما يرجع الاتصال', 'Manual entry saved; it reaches the company when the connection returns']) : T(['انحفظ الرفض', 'Refusal saved']), 'info');
    idle();
  }
  async function undo(crossed) {
    const d = U.lastDone;
    if (!d) return;
    const r = await client.undo(d.aid, crossed);
    if (r.ok) { U.lastDone = null; toast(crossed === 'no' ? T(['تصحّح: ما دخل', 'Corrected: did not enter']) : T(['تصحّح: حالته غير مؤكدة', 'Corrected: status unknown']), 'info'); }
    else toast(T(r.reason === 'late' ? ['فات وقت التصحيح (10 دقائق). يصحّح الأمن من اللوحة.', 'Too late to correct here (10 minutes). Security can fix it from the dashboard.'] : ['ما تم التصحيح.', 'Correction failed.']), 'bad');
    U.undoOpen = false;
    idle();
  }

  /* ---------- الكاميرا ---------- */
  async function startCam() {
    U.camErr = '';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      U.cam = 'on'; render();
      const video = root.querySelector('video');
      video.srcObject = stream;
      await video.play();
      const det = 'BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats?.())?.includes('qr_code') ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
      // jsQR ينحمّل فقط لو المتصفح ما يدعم BarcodeDetector
      const jsQR = det ? null : (await import('jsqr')).default;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const loop = async () => {
        if (U.cam !== 'on') return;
        const vid = root.querySelector('video');
        if (vid && vid.readyState >= 2 && U.view === 'idle' && !busy) {
          let text = null;
          try {
            if (det) { const r = await det.detect(vid); text = r[0]?.rawValue || null; }
            else {
              const w = 640, h = Math.round(640 * vid.videoHeight / vid.videoWidth) || 480;
              canvas.width = w; canvas.height = h;
              ctx.drawImage(vid, 0, 0, w, h);
              const r = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
              text = r?.data || null;
            }
          } catch (e) {}
          if (text && text.startsWith('ZP1.')) handle(text, 'cam');
        }
        scanLoop = setTimeout(loop, det ? 120 : 180);
      };
      loop();
    } catch (e) {
      U.cam = 'off';
      U.camErr = T(['ما قدرنا نفتح الكاميرا. اسمح للمتصفح باستخدامها، أو الصق الرمز يدويًا.', 'Could not open the camera. Allow camera access, or paste a code instead.']);
      render();
    }
  }
  function stopCam() {
    U.cam = 'off';
    clearTimeout(scanLoop);
    stream && stream.getTracks().forEach(t => t.stop());
    stream = null;
  }

  /* ---------- سيناريوهات العرض ---------- */
  async function scenario(k, remote) {
    if (k === 'tamper' || k === 'copy') {
      // لو الشاشة لسا على نتيجة سابقة، نرجع للانتظار: البوابة تتجاهل أي رمز وهي تعرض نتيجة،
      // فكانت محاولة "التزوير" في الجولة التلقائية تضيع بصمت
      if (['done', 'deny'].includes(U.view)) idle();
      U.nextAttack = k; toast(T(['جاهز: قرّب الرمز الحين', 'Ready: present the code now']), 'info');
    }
    if (k === 'replay' || k === 'replay2') {
      if (!U.last) { toast(T(['ما فيه رمز سابق. اعرض الرمز مرة أولًا', 'No previous code yet. Present one first']), 'bad'); return; }
      if (busy || !client.paired) return;
      if (U.view !== 'idle') idle();
      busy = true;
      // replay: نفس البوابة (يرفضه الفحص المحلي). replay2: نتجاوز الفحص المحلي كأننا بوابة ثانية، فالشركة ترفضه.
      try { await check(U.last.code, k, U.mode, { skipLocal: k === 'replay2' }); } finally { busy = false; }
    }
    if (k === 'branch') { U.simBranch = U.simBranch ? null : (client.branch === 'RUH' ? 'JED' : 'RUH'); toast(U.simBranch ? T(['البوابة تتصرف كأنها في {b}', 'The gate now acts as if at {b}'], { b: bName(U.simBranch) }) : T(['رجعت لفرعها', 'Back to its branch']), 'info'); }
    if (k === 'time') { U.clock = U.clock ? 0 : 10 * 3600e3; toast(U.clock ? T(['ساعة البوابة متقدمة 10 ساعات', 'Gate clock is 10 hours ahead']) : T(['رجعت الساعة للوقت الحالي', 'Clock back to now']), 'info'); }
    if (k === 'offline') { client.setSimOffline(!client.simOffline); toast(client.simOffline ? T(['البوابة الحين بدون اتصال: تفحص محليًا والحارس يقرر يدويًا', 'Gate is offline: it checks locally and the guard decides manually']) : T(['رجع الاتصال', 'Back online']), 'info'); }
    // اللي يخص الشركة والمحافظ: طلب موقّع بمفتاح هذي البوابة، والشركة تنفّذ وتبثّ
    if ((k === 'revoke' || k === 'emp-expired' || k === 'clear') && !remote) client.requestScenario(k);
    if (k === 'clear') { U.clock = 0; U.nextAttack = null; U.simBranch = null; client.setSimOffline(false); }
    render();
  }

  /* ---------- الشاشات ---------- */
  const tone = () => ({ deny: 'is-bad', done: 'is-ok', match: 'is-match', offline: 'is-warn' }[U.view] || '');
  function view() {
    return html`<div class="g-wrap ${tone()}">
      <header class="g-top">
        <div class="g-where">${MARK(26)}<div><b>${client.branch ? bName(client.branch) + (client.n ? ' · ' + T(['بوابة {n}', 'Gate {n}'], { n: fmtNum(client.n) }) : '') : T(['جهاز بوابة', 'Gate device'])}</b><small>${T(COMPANY.name)}</small></div></div>
        ${client.paired ? html`<div class="g-mode" role="group" aria-label="${T(['وضع البوابة', 'Gate mode'])}">
          <button type="button" class="${U.mode === 'in' ? 'on' : ''}" data-a="mode" data-m="in" aria-pressed="${U.mode === 'in'}">${T(['دخول', 'Entry'])}</button>
          <button type="button" class="${U.mode === 'out' ? 'on' : ''}" data-a="mode" data-m="out" aria-pressed="${U.mode === 'out'}">${T(['خروج', 'Exit'])}</button>
        </div>` : ''}
        <div class="g-stat" data-top></div>
        <button class="iconbtn" data-a="settings" aria-label="${T(['الإعدادات', 'Settings'])}">${icon('settings')}</button>
      </header>
      ${U.settings ? vSettings() : ''}
      ${raw(embedded ? '<section class="g-main">' : '<main class="g-main">')}${body()}${raw(embedded ? '</section>' : '</main>')}
      ${showScenarios && client.paired ? vScenarios() : ''}
    </div>`;
  }
  function body() {
    switch (U.view) {
      case 'unpaired': return vUnpaired();
      case 'checking': return html`<div class="g-idle" role="status"><div class="spinner" aria-hidden="true"></div><h1>${T(['نتأكد من الشركة…', 'Checking with the company…'])}</h1><p class="muted">${T(['الفحص المحلي سليم. الشركة تتأكد إن الرمز ما انستخدم في بوابة ثانية.', 'Local checks passed. The company is confirming the code was not used at another gate.'])}</p></div>`;
      case 'deny': return vDeny();
      case 'match': return vMatch();
      case 'done': return vDone();
      case 'offline': return vOffline();
      default: return vIdle();
    }
  }
  function vUnpaired() {
    return html`<div class="g-idle g-pair">
      <div class="g-big neutral">${icon('lock', 64)}</div>
      <h1>${T(['هذا الجهاز مو مسجّل كبوابة', 'This device is not a registered gate'])}</h1>
      <p class="muted">${T(['اطلب من مدير النظام أو الأمن رمز تسجيل من صفحة "أجهزة البوابات" في بوابة الشركة، وامسحه بهذا الجهاز أو الصق الرابط هنا. الرمز يشتغل مرة وحدة خلال 10 دقائق.', 'Ask an administrator or security for a registration code from the “Gate devices” page of the company portal. Scan it with this device or paste the link here. It works once, within 10 minutes.'])}</p>
      ${U.pairing ? html`<div class="spinner" aria-hidden="true"></div><p>${T(['جاري التسجيل…', 'Registering…'])}</p>` : html`<form class="pastebox" data-form="pair"><label for="pairIn">${T(['رابط التسجيل', 'Registration link'])}</label><textarea id="pairIn" dir="ltr" rows="3" placeholder="https://…#/gate?…&pair=…"></textarea><button class="btn primary" type="submit">${T(['سجّل البوابة', 'Register gate'])}</button></form>`}
      ${U.pairErr ? html`<p class="note bad" role="alert">${U.pairErr}</p>` : ''}
    </div>`;
  }
  function vIdle() {
    const d = U.lastDone && Date.now() - U.lastDone.at < UNDO_MS ? U.lastDone : null;
    return html`<div class="g-idle">
      <div class="viewfinder ${U.cam === 'on' ? 'live' : ''}">
        ${U.cam === 'on' ? raw('<video playsinline muted></video>') : html`<div class="vf-empty">${icon('scan', 56)}</div>`}
        <span class="vf-corners" aria-hidden="true"></span><span class="vf-laser" aria-hidden="true"></span>
      </div>
      <h1>${U.mode === 'in' ? T(['قرّب رمزك من الكاميرا', 'Hold your code up to the camera']) : T(['تسجيل خروج: قرّب رمزك', 'Exit: hold up your code'])}</h1>
      <p class="muted">${T(['الحارس يطابق اسمك مع هويتك بعينه. ما نصوّر هويتك ولا نحتفظ بها.', 'The guard matches your name with your ID by eye. We do not photograph or keep your ID.'])}</p>
      ${U.camErr ? html`<p class="note bad">${U.camErr}</p>` : ''}
      <div class="row center wrap">
        ${U.cam === 'on' ? html`<button class="btn ghost" data-a="camOff" type="button">${icon('cam', 18)}${T(['أوقف الكاميرا', 'Stop camera'])}</button>` : html`<button class="btn primary" data-a="camOn" type="button">${icon('cam', 18)}${T(['شغّل الكاميرا', 'Start camera'])}</button>`}
        <button class="btn ghost" data-a="paste" type="button">${icon('copy', 18)}${T(['الصق رمز', 'Paste a code'])}</button>
      </div>
      ${U.pasting ? html`<form class="pastebox" data-form="paste"><label for="pasteIn">${T(['الرمز', 'Code'])}</label><textarea id="pasteIn" dir="ltr" rows="3" placeholder="ZP1.…"></textarea><button class="btn primary" type="submit">${T(['تحقق', 'Verify'])}</button></form>` : ''}
      ${d ? html`<div class="g-last">
        <span>${icon('check', 16)}${T(['آخر تأكيد: {n}، {t}', 'Last confirmed: {n}, {t}'], { n: d.name || '—', t: fmtTime(d.at) })}</span>
        ${U.undoOpen ? html`<span class="row wrap"><button class="btn ghost sm" data-a="undo" data-c="no" type="button">${T(['متأكد إنه ما عبر', 'Sure they did not cross'])}</button><button class="btn ghost sm" data-a="undo" data-c="unknown" type="button">${T(['مو متأكد', 'Not sure'])}</button></span>`
          : html`<button class="btn link" data-a="undoOpen" type="button">${T(['تصحيح', 'Correct'])}</button>`}
      </div>` : ''}
    </div>`;
  }
  function vChecks(v) {
    if (!v) return '';
    return html`<ul class="g-checks">${GATE_CHECKS.filter(k => k !== 'format' || !v.res.format).map(k => html`<li class="${v.res[k] ? 'y' : 'n'}">${icon(v.res[k] ? 'check' : 'x', 15)}${T(CHECK_NAMES[k])}</li>`)}</ul>`;
  }
  function vDeny() {
    const r = U.res;
    const mism = r.reason === 'mismatch-done';
    return html`<div class="g-result" role="alert">
      <div class="g-big">${icon('x', 96)}</div>
      <h1>${mism ? T(['التصريح انعلّق', 'Pass suspended']) : T(['الدخول مرفوض', 'Entry denied'])}</h1>
      <p class="g-sub">${mism ? T(['الهوية ما طابقت الاسم. تم إبلاغ المضيف، وصاحب التصريح يراجعه.', 'The ID did not match the name. The host has been notified to review it.']) : T(REASONS[r.reason] || REASONS.format)}</p>
      ${r.central ? html`<p class="chip">${icon('building', 14)}${r.atConfirm ? T(['رفضته الشركة لحظة التأكيد', 'Refused by the company at confirmation']) : T(['قرار الشركة', 'Company decision'])}</p>` : ''}
      ${vChecks(r.v)}
      ${r.v ? html`<p class="g-ms">${T(['زمن الفحص المحلي', 'Local check time'])} <b dir="ltr">${r.v.ms.toFixed(1)} ms</b>${r.atk ? html` <span class="chip">${T(['سيناريو', 'Scenario'])}: ${T(SCENARIOS.find(s => s.k === r.atk)?.t || ['', ''])}</span>` : ''}</p>` : ''}
      ${r.v ? lensBlock(T(['ما قرأته البوابة', 'What the gate read']), { pass: r.v.claims, holderProof: r.v.kb, checks: r.v.res }) : ''}
      <div class="g-timer" aria-hidden="true"><i></i></div>
      <button class="btn ghost" data-a="dismiss" type="button">${T(['التالي', 'Next'])}</button>
    </div>`;
  }
  function vMatch() {
    const a = U.res.a;
    const left = Math.max(0, Math.round((a.exp - Date.now()) / 1000));
    const out = a.mode === 'out';
    return html`<div class="g-result g-match" role="alert">
      <p class="g-step">${out ? T(['تسجيل خروج', 'Exit']) : T(['طابق الهوية قبل ما يدخل', 'Match the ID before entry'])}</p>
      <h1 class="g-name">${a.name || T(['الاسم غير متاح', 'Name unavailable'])}</h1>
      ${a.firstOnly && !out ? html`<p class="note warn">${icon('info', 16)}${T(['شارك الاسم الأول فقط. طابق الاسم الأول مع الهوية.', 'Only the first name was shared. Match the first name with the ID.'])}</p>` : ''}
      ${!a.name && !out ? html`<p class="note bad">${icon('info', 16)}${T(['الاسم انحذف (سحب موافقة أو انتهاء مدة). ما تقدر تطابق: اتبع الإجراء اليدوي أو ارفض.', 'The name was deleted (consent withdrawn or retention). You cannot match it: follow the manual procedure or refuse.'])}</p>` : ''}
      <dl class="g-facts">
        <div><dt>${T(['النوع', 'Type'])}</dt><dd>${T(VTYPES[a.vtype === 'contractor' ? 'c' : 'v'])}</dd></div>
        <div><dt>${T(['المضيف', 'Host'])}</dt><dd>${a.host ? T(a.host) : '—'}</dd></div>
        <div><dt>${T(['المكان', 'Area'])}</dt><dd>${zName(a.zone)}</dd></div>
        <div><dt>${T(['المهلة', 'Time left'])}</dt><dd class="num" data-left>${fmtNum(left)} ${T(['ث', 's'])}</dd></div>
      </dl>
      ${a.escort && !out ? html`<p class="g-escort">${icon('users', 20)}${T(['مرافقة إلزامية: لا يدخل إلا مع المضيف', 'Escort required: only with the host'])}</p>` : ''}
      ${!out ? html`<p class="g-rule">${icon('eyeoff', 16)}${T(['شوف الهوية الأصلية بعينك. لا تصوّرها ولا تحتفظ فيها ولا تكتب رقمها.', 'Look at the original ID. Do not photograph it, keep it, or write down its number.'])}</p>` : ''}
      <div class="g-decide">
        ${out ? html`<button class="btn primary big" data-a="decide" data-o="admit" type="button" ${U.deciding ? raw('disabled') : ''}>${icon('check', 20)}${T(['سجّل الخروج', 'Record exit'])}</button>
          <button class="btn ghost" data-a="decide" data-o="cancel" type="button" ${U.deciding ? raw('disabled') : ''}>${T(['إلغاء', 'Cancel'])}</button>`
        : html`<button class="btn primary big" data-a="decide" data-o="admit" type="button" ${U.deciding || !a.name ? raw('disabled') : ''}>${icon('check', 20)}${T(['الهوية مطابقة: دخل', 'ID matches: admitted'])}</button>
          <button class="btn danger big" data-a="decide" data-o="mismatch" type="button" ${U.deciding ? raw('disabled') : ''}>${icon('x', 20)}${T(['الهوية ما تطابق', 'ID does not match'])}</button>
          <button class="btn ghost" data-a="decide" data-o="cancel" type="button" ${U.deciding ? raw('disabled') : ''}>${T(['ما دخل (سبب ثاني)', 'Did not enter (other reason)'])}</button>`}
      </div>
      <p class="small muted">${T(['المسح وحده ما يسجّل دخول. الدخول ينحسب لما تضغط "دخل".', 'Scanning alone does not record entry. Entry counts when you press “admitted”.'])}</p>
    </div>`;
  }
  function vDone() {
    const a = U.res.a, out = a.mode === 'out';
    return html`<div class="g-result" role="alert">
      <div class="g-big">${icon('check', 96)}</div>
      <h1>${out ? T(['تم تسجيل الخروج', 'Exit recorded']) : T(['تفضّل بالدخول', 'Welcome in'])}</h1>
      <p class="g-sub">${out ? T(['مع السلامة، {n}.', 'Goodbye, {n}.'], { n: a.name || '' }) : T(['{n}، توجّه إلى {z}.', '{n}, head to {z}.'], { n: a.name || '', z: zName(a.zone) })}</p>
      <div class="g-recv">
        <div><h4>${T(['وصل للحارس', 'The guard saw'])}</h4><ul class="yes"><li>${T(['الاسم', 'Name'])}</li><li>${T(['المضيف والمكان', 'Host and area'])}</li></ul></div>
        <div><h4>${T(['ما انحفظ أبدًا', 'Never stored'])}</h4><ul class="no"><li>${T(['رقم الهوية', 'ID number'])}</li><li>${T(['صورة الهوية', 'ID photo'])}</li><li>${T(['رقم الجوال', 'Phone number'])}</li></ul></div>
      </div>
      <div class="g-timer slow" aria-hidden="true"><i></i></div>
      <button class="btn ghost" data-a="dismiss" type="button">${T(['التالي', 'Next'])}</button>
    </div>`;
  }
  function vOffline() {
    const r = U.res;
    return html`<div class="g-result" role="alert">
      <div class="g-big">${icon('wifioff', 88)}</div>
      <h1>${T(['ما قدرنا نوصل للشركة', 'Could not reach the company'])}</h1>
      <p class="g-sub">${T(['الفحص المحلي سليم، لكن ما نقدر نتأكد من التكرار في البوابات الثانية ولا نعرض الاسم.', 'Local checks passed, but we cannot confirm other gates or show the name.'])}</p>
      ${vChecks(r.v)}
      <p class="note warn">${icon('info', 16)}<span>${T(['اتبع الإجراء اليدوي: شوف الهوية، واتصل بالمضيف للتأكد. التسجيل اليدوي ينرسل للشركة لما يرجع الاتصال وتراجعه.', 'Follow the manual procedure: check the ID and call the host. The manual entry is sent to the company when the connection returns, and reviewed.'])}</span></p>
      <div class="g-decide">
        <button class="btn primary" data-a="manual" data-o="admit" type="button">${T(['سجّل دخول يدوي', 'Record manual entry'])}</button>
        <button class="btn ghost" data-a="manual" data-o="cancel" type="button">${T(['ما دخل', 'Did not enter'])}</button>
      </div>
    </div>`;
  }
  function vScenarios() {
    return html`<section class="g-scen" aria-label="${T(['جرّب محاولات الغش', 'Try to cheat'])}">
      <h3>${T(['جرّب محاولات الغش', 'Try to cheat'])}</h3>
      <div class="scen-grid">${SCENARIOS.map(s => html`<button type="button" class="scen ${U.nextAttack === s.k || (s.k === 'time' && U.clock) || (s.k === 'branch' && U.simBranch) ? 'on' : ''}" data-a="scen" data-k="${s.k}">${icon(s.ic, 18)}<span><b>${T(s.t)}</b><small>${T(s.d)}</small></span></button>`)}
        <button type="button" class="scen ${client.simOffline ? 'on' : ''}" data-a="scen" data-k="offline">${icon('wifioff', 18)}<span><b>${T(['بدون اتصال', 'Offline'])}</b><small>${T(['فحص محلي وقرار يدوي', 'Local check, manual decision'])}</small></span></button>
        <button type="button" class="scen ghost" data-a="scen" data-k="clear">${icon('reset', 18)}<span><b>${T(['رجّع كل شي', 'Reset all'])}</b></span></button>
      </div>
    </section>`;
  }
  function vSettings() {
    return html`<div class="g-settings">
      ${client.paired ? html`<p class="small muted">${T(['مسجّلة في {b} برقم {g}. بصمة الشركة: {t}', 'Registered at {b} as {g}. Company fingerprint: {t}'], { b: bName(client.branch), g: client.gid, t: (client.tp || '').slice(0, 10) + '…' })}</p>` : ''}
      <div class="row wrap">
        <button class="btn ghost sm" data-a="lang" type="button">${icon('globe', 16)}${lang() === 'ar' ? 'English' : 'العربية'}</button>
        <button class="btn ghost sm" data-a="mute" type="button">${icon(isMuted() ? 'mute' : 'sound', 16)}${isMuted() ? T(['شغّل الصوت', 'Sound on']) : T(['اكتم الصوت', 'Mute'])}</button>
        <button class="btn ghost sm" data-a="lens" type="button">${icon('lens', 16)}${lensOn() ? T(['أخفِ العدسة التقنية', 'Hide tech lens']) : T(['العدسة التقنية', 'Tech lens'])}</button>
        ${client.paired ? html`<button class="btn danger sm" data-a="forget" type="button">${icon('reset', 16)}${T(['ألغِ تسجيل هذا الجهاز', 'Unregister this device'])}</button>` : ''}
      </div>
    </div>`;
  }
  function paintTop() {
    const el = root.querySelector('[data-top]');
    if (!el) return;
    const net = client.simOffline ? 'offline' : bus.status;
    const netLabel = { online: T(['متصلة', 'Online']), offline: T(['بدون اتصال', 'Offline']), local: T(['هذا الجهاز', 'This device']), connecting: T(['جاري الاتصال', 'Connecting']) }[net];
    const st = client.status;
    el.innerHTML = String(html`<span class="pill ${net === 'offline' ? 'warn' : 'ok'}">${icon(net === 'offline' ? 'wifioff' : 'wifi', 15)}${netLabel}</span>
      ${st ? html`<span class="pill">${icon('shield', 15)}${T(['قائمة الإلغاء: نسخة {v}', 'Revocation list v{v}'], { v: fmtNum(st.ver) })}</span>` : ''}
      ${client.queued ? html`<span class="pill warn">${T(['بانتظار الإرسال: {n}', 'Waiting to send: {n}'], { n: fmtNum(client.queued) })}</span>` : ''}
      <span class="pill clock ${U.clock ? 'warn' : ''}">${icon('clock', 15)}${fmtTime(Date.now() + U.clock)}</span>`);
  }
  function render() {
    root.innerHTML = String(view());
    paintTop();
    if (U.cam === 'on' && U.view === 'idle' && stream) {
      const v = root.querySelector('video');
      if (v) { v.srcObject = stream; v.play().catch(() => {}); }
    }
  }
  // عدّاد مهلة التأكيد، والرجوع للانتظار لو انتهت
  tick = setInterval(() => {
    paintTop();
    if (U.view !== 'match') return;
    const left = Math.round((U.res.a.exp - Date.now()) / 1000);
    const el = root.querySelector('[data-left]');
    if (el) el.textContent = fmtNum(Math.max(0, left)) + ' ' + T(['ث', 's']);
    if (left <= 0) { toast(T(REASONS['expired-auth']), 'bad'); idle(); }
  }, 1000);

  const actions = {
    camOn: startCam, camOff: () => { stopCam(); render(); },
    paste: () => { U.pasting = !U.pasting; render(); root.querySelector('#pasteIn')?.focus(); },
    dismiss: idle,
    settings: () => { U.settings = !U.settings; render(); },
    mode: a => { U.mode = a.dataset.m; render(); },
    decide: a => decide(a.dataset.o, a.dataset.o === 'cancel' ? 'guard' : null),
    manual: a => manual(a.dataset.o),
    undoOpen: () => { U.undoOpen = true; render(); },
    undo: a => undo(a.dataset.c),
    scen: a => scenario(a.dataset.k),
    lang: () => setLang(lang() === 'ar' ? 'en' : 'ar'),
    mute: () => { setMuted(!isMuted()); render(); },
    lens: () => setLens(!lensOn()),
    forget: async () => { await client.forget(); U.view = 'unpaired'; U.settings = false; render(); }
  };
  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (a && root.contains(a) && actions[a.dataset.a]) { e.preventDefault(); actions[a.dataset.a](a); }
  });
  root.addEventListener('submit', e => {
    const f = e.target.dataset.form;
    if (f === 'paste') { e.preventDefault(); const t = root.querySelector('#pasteIn').value.trim(); U.pasting = false; handle(t, 'paste'); }
    if (f === 'pair') { e.preventDefault(); const p = parsePairLink(root.querySelector('#pairIn').value); if (p.secret) doPair(p.secret, p.ck); }
  });
  const offLang = onLang(render), offLens = onLensChange(render);
  render();
  if (!client.paired && pair) doPair(pair, ck);

  return {
    get branch() { return client.branch; },
    get view() { return U.view; },
    scenario, handle,
    /** للجولة التلقائية: الحارس يطابق ويأكد الدخول. */
    async autoAdmit() { if (U.view === 'match') await decide('admit'); },
    destroy() { stopCam(); clearInterval(tick); clearTimeout(resTimer); offLang(); offLens(); client.close(); bus.close(); }
  };
}
