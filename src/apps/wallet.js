// محفظة الزائر (تطبيق الجوال)
// ----------------------------------------------------------------------------
// المحفظة تحمل هوية الزائر (SD-JWT من نفاذ، محاكاة) ومفتاحًا خاصًا لكل شركة،
// وترسل الطلبات موقّعة ومشفّرة لصندوق الشركة، وتعرض رمز البوابة المتجدد.
//
// الثقة بالشركة: المحفظة ما ترسل اسم الزائر إلا لشركة تأكدت من مفتاحها:
//   • من جهاز ثاني: بصمة المفتاح (ck) لازم توصل في رابط الانضمام من رمز QR على شاشة العرض.
//   • من نفس الجهاز (الجولة): الرسالة جاية من نفس المتصفح، فنثق فيها مباشرة.
// ----------------------------------------------------------------------------
import { genKey, pubJwk, randomCode, randomB64, nowSec, jwsSign, thumbprint, jwsDecode } from '../core/crypto.js';
import { issueIdentity, issueEmployment, presentSd, signRequest, presentPass, getBit, fingerprint } from '../core/creds.js';
import { verifyTrust, shortCode, openMsg, TYP } from '../core/proto.js';
import { inArtifact } from '../net/room.js';
import { seal } from '../core/seal.js';
import * as db from '../state/db.js';
import {
  sep, html, raw, T, icon, MARK, fmtDayTime, fmtNum, fmtDur, COMPANY, BRANCHES, VTYPES, PURPOSES, PERSON, JOB, bName, zName,
  passCard, attachTilt, askMotion, optGroup, val, sleep, sound, vibrate, toast, lensBlock, decodeJws, short, qrSvg, vt, lang,
  setLang, isMuted, setMuted, lensOn, setLens, onLang, onLensChange, reducedMotion, deferWhileTyping
} from '../ui/kit.js';

const L = {
  intro: [
    { t: ['هويتك في جيبك', 'Your ID, in your pocket'], p: ['وثّق هويتك مرة وحدة عبر نفاذ. بياناتك تنحفظ مشفّرة في هذا الجوال فقط.', 'Verify once with Nafath. Your data stays encrypted on this phone only.'], ic: 'key' },
    { t: ['أنت تقرر وش يوصل', 'You choose what is shared'], p: ['كل جهة تشوف اللي تحتاجه بس. رقم هويتك وتاريخ ميلادك ما يطلعون من جوالك.', 'Each place sees only what it needs. Your ID number and birth date never leave this phone.'], ic: 'eye' },
    { t: ['نفس المحفظة لكل مكان', 'One wallet, every door'], p: ['شركة، موقع عمل، فندق، مجمع سكني: أي جهة تنضم تتحقق منك بنفس المحفظة. ما تعبّي نموذج، وما أحد يصوّر هويتك.', 'A company, a site, a hotel, a compound: any member organisation checks you with the same wallet. No forms, and nobody photographs your ID.'], ic: 'gate' }
  ]
};
const REQ_FIELDS = { fullName: ['الاسم الكامل', 'Full name'], firstName: ['الاسم الأول', 'First name'] };
const REQ_HEAD = {
  pending: ['طلبك عند {c}', 'Your request is with {c}'],
  unsent: ['طلبك ما وصل {c} بعد', 'Your request has not reached {c} yet'],
  rejected: ['{c} رفضت طلبك', '{c} declined your request'],
  returned: ['{c} رجّعت طلبك', '{c} returned your request']
};
/** أقصى فرق بين ساعة الجوال وساعة الشركة لرسائلها الموقّعة (ثواني). ساعات الجوالات أحيانًا تنحرف. */
const WALLET_SKEW = 300;

/**
 * @param {HTMLElement} root
 * @param {object} o
 * @param {Function} o.makeBus
 * @param {string}  [o.ns]
 * @param {boolean} [o.embedded]
 * @param {string}  [o.ck]   بصمة مفتاح الشركة من رابط الانضمام (تثبيت الثقة)
 * @param {Function} [o.emit]
 */
export async function mountWallet(root, { makeBus, ns = 'wallet', embedded = false, ck = null, emit = () => {} }) {
  let W = await db.get(ns + ':state');
  let bus = null;
  const U = { screen: 'intro', intro: 0, nf: null, cands: [], refused: new Set(), trustRefused: false, form: { role: 'contractor', branch: 'RUH', purpose: 'maint', shareFull: true }, ctx: null, sel: null, tab: 'passes', busy: false, qr: null, err: '' };
  const pending = new Map();
  let qrTimer = null, clockTimer = null, cleanupTilt = () => {}, wake = null;
  let company = null; // حزمة الثقة بعد التحقق: { pub, box, status, tp }

  const save = () => db.set(ns + ':state', W);
  /** اسم صاحب المحفظة: اللي كتبه وقت التوثيق، أو اسم العرض الافتراضي للمحافظ القديمة والجولة. */
  const me = () => W?.person || { fullName: PERSON.fullName[0], firstName: PERSON.firstName[0] };
  root.classList.add('wallet');
  if (embedded) root.classList.add('embedded');
  // تحديثات من برّا (رسالة من الشركة، المؤقت الدوري) ما تمسح اللي يكتبه الزائر
  const refresh = deferWhileTyping(root, () => render());

  /* ---------- بدء ---------- */
  /*
   * أي أحد في غرفة العرض يقدر يرسل للمُرحّل. فكل رسالة من الشركة للمحفظة لازم تكون موقّعة بمفتاح
   * الشركة المثبّت، ومربوطة برمز هذي المحفظة ونوع الرسالة (company-core: toWallet).
   * اللي يوصل قبل ما نعرف مفتاح الشركة ينحفظ، ويتفحص أول ما نتأكد منها.
   */
  const early = [];
  function secure(type, fn) {
    bus.on(type, async d => {
      if (!company) { if (early.length < 20) early.push([type, d, fn]); return; }
      const b = await openMsg(company.pub, d?.jws, TYP.wallet, nowSec(), WALLET_SKEW);
      if (b && b.t === type && b.w === W.code) fn(b.d);
    });
  }
  function flushEarly() {
    const q = early.splice(0);
    for (const [type, d, fn] of q) openMsg(company.pub, d?.jws, TYP.wallet, nowSec(), WALLET_SKEW).then(b => { if (b && b.t === type && b.w === W.code) fn(b.d); });
  }
  function startBus() {
    bus = makeBus(W.code);
    secure('chal', d => { const p = pending.get(d.ref); if (p) { pending.delete(d.ref); p(d); } });
    secure('invite', onInvite);
    secure('decision', onDecision);
    secure('request-ack', d => { const r = W.requests.find(x => x.id === d.requestId); if (r && !r.acked) { r.acked = true; if (r.status === 'unsent') r.status = 'pending'; save(); refresh(); } });
    secure('pass-status', d => { const p = W.passes.find(x => x.c.jti === d.jti); if (p && (p.revoked !== !!d.revoked || p.suspended !== !!d.suspended)) { p.revoked = !!d.revoked; p.suspended = !!d.suspended; save(); refresh(); } });
    secure('withdraw-ok', d => {
      const r = W.receipts.find(x => x.requestId === d.requestId);
      if (r && r.withdrawn !== 'confirmed') { r.withdrawn = 'confirmed'; save(); refresh(); toast(T(['الشركة حذفت اسمك من سجلاتها', 'The company deleted your name from its records']), 'ok'); }
    });
    bus.on('trust', onTrust);
    // سيناريو العرض: فقط لو موقّع من الشركة (الجمهور ما يقدر يرسله)
    bus.on('scenario', async d => {
      if (!company) return;
      const b = await openMsg(company.pub, d?.jws, TYP.scenario, nowSec());
      if (!b) return;
      if (b.kind === 'emp-expired') { W.flags.empExpired = true; save(); toast(T(['سيناريو: إثبات العمل صار منتهي', 'Scenario: employment proof is now expired']), 'info'); }
      if (b.kind === 'clear') { W.flags.empExpired = false; save(); }
    });
    bus.onStatus(() => paintStatus());
    bus.send('trust-req', {}, 'company');
  }

  /**
   * الجوال ممكن ينقفل أو تنقطع شبكته وقت ما الشركة ترد، والمُرحّل يعطي الجهاز الراجع آخر 20 ثانية بس.
   * فالمحفظة تسأل الشركة عن طلباتها المعلّقة وتصاريحها: أول ما تتأكد من الشركة، ولما ترجع الصفحة
   * للواجهة، وكل 15 ثانية ما دام فيه طلب ينتظر. الشركة ترد بنفس الرسائل الموقّعة.
   */
  function sync() {
    if (!bus || !company || !W) return;
    const ids = W.requests.filter(r => ['pending', 'unsent'].includes(r.status) && Date.now() - r.at < 24 * 3600e3).map(r => r.id).slice(0, 20);
    const jtis = W.passes.filter(p => Date.now() / 1000 < p.c.exp).map(p => p.c.jti).slice(0, 20);
    if (ids.length || jtis.length) bus.send('sync-req', { wallet: W.code, ids, jtis }, 'company');
  }
  const onVisible = () => { if (!document.hidden) sync(); };
  document.addEventListener('visibilitychange', onVisible);
  const syncTimer = setInterval(() => { if (W?.requests.some(r => ['pending', 'unsent'].includes(r.status))) sync(); }, 15e3);
  /** حزمة ثقة وصلت: نتحقق من توقيعها ومن البصمة المثبّتة، وبعدها نحدّث حالة الإلغاء. */
  async function onTrust(d, m) {
    try {
      const t = await verifyTrust(d?.jws, W.pin || null);
      if (!t.ok) return;
      if (!W.pin) {
        // بدون بصمة من رمز QR: نثق تلقائيًا فقط لو الرسالة من نفس الجهاز، أو من قناة المشرفين في غرفة claude.ai
        // (المنصة تمنع غير صاحب العرض من الإرسال عليها، شوف net/room.js).
        // غير كذا (رابط انتشر بدون البصمة): نعرض "رمز الشركة" والزائر يقارنه بعينه مع شاشة الشركة.
        if (m?.via !== 'local' && m?.via !== 'admin') {
          if (!U.refused.has(t.tp) && !U.cands.some(c => c.tp === t.tp) && U.cands.length < 3) { U.cands.push(t); refresh(); }
          return;
        }
        W.pin = t.tp;
      }
      const first = !company;
      company = t; U.cands = [];
      for (const p of W.passes) p.revoked = !!getBit(t.status.bits, p.c.s);
      save(); if (['home', 'pass', 'consent'].includes(U.screen)) refresh();
      if (first) { flushEarly(); sync(); }
    } catch (e) {}
  }

  if (W && W.v === 2 && W.onboarded) {
    // رابط انضمام جديد ببصمة شركة: هو المرجع (الزائر مسحه بنفسه من شاشة العرض)
    if (ck && W.pin !== ck) { W.pin = ck; save(); }
    U.screen = 'home'; startBus();
  } else W = null;

  /* ---------- أدوات ---------- */
  const passState = p => p.revoked ? 'revoked' : p.suspended ? 'suspended' : Date.now() / 1000 > p.c.exp ? 'expired' : Date.now() / 1000 < p.c.nbf ? 'upcoming' : 'active';
  const go = (screen, extra = {}) => { Object.assign(U, { screen, err: '' }, extra); vt(render); root.scrollTop = 0; };

  async function ensureRel() {
    const now = nowSec();
    let rel = W.rel.rawasi;
    if (!rel) {
      const k = await genKey(false); // مفتاح خاص بهذه الشركة فقط
      const jwk = await pubJwk(k.publicKey);
      rel = W.rel.rawasi = { priv: k.privateKey, jwk, tp: await thumbprint(jwk) };
      rel.nid = await issueIdentity(jwk, { fullName: me().fullName, firstName: me().firstName, idNumber: PERSON.idNumber, birthDate: PERSON.birthDate }, now);
    }
    if (!rel.emp || rel.empExpired !== !!W.flags.empExpired) {
      rel.emp = await issueEmployment(rel.jwk, { employer: JOB.employer[0], role: JOB.role[0], employeeNo: JOB.employeeNo }, now, { expired: W.flags.empExpired });
      rel.empExpired = !!W.flags.empExpired;
    }
    await save();
    return rel;
  }

  /** رمز تحقق لمرة وحدة من الشركة. لو الرد ما وصل (شبكة متقطعة) نطلبه مرة ثانية كل 2.5 ثانية. */
  function challenge() {
    const ref = randomB64(6);
    return new Promise((res, rej) => {
      let tries = 0;
      const ask = () => { if (!pending.has(ref)) return; if (tries++ >= 5) { pending.delete(ref); rej(new Error('timeout')); return; } bus.send('chal-req', { wallet: W.code, ref }, 'company'); setTimeout(ask, 2500); };
      pending.set(ref, d => { pending.delete(ref); res(d); });
      ask();
    });
  }

  /* ---------- رسائل واردة ---------- */
  function onInvite(d) {
    if (W.invites.some(i => i.id === d.id)) return;
    W.invites.unshift({ ...d, at: Date.now(), status: 'new' });
    save();
    sound('notify'); vibrate([30, 40, 30]);
    toast(T(['وصلتك دعوة من {c}', 'New invite from {c}'], { c: T(COMPANY.name) }), 'info');
    emit('invite', d);
    if (U.screen === 'home') refresh();
  }
  function onDecision(d) {
    const r = W.requests.find(x => x.id === d.requestId);
    if (!r || (r.status !== 'pending' && r.status === d.status)) return; // رد قديم أو مكرر
    r.status = d.status; r.reason = d.reason;
    if (d.status === 'approved' && d.pass) {
      const c = jwsDecode(d.pass).payload;
      if (r) r.passId = c.jti;
      if (W.passes.some(p => p.c.jti === c.jti)) { save(); refresh(); return; }
      W.passes.unshift({ jws: d.pass, c, at: Date.now(), requestId: d.requestId, revoked: false, fresh: true });
      save();
      sound('stamp'); vibrate([60, 30, 90]);
      emit('pass', { jti: c.jti });
      go('pass', { sel: c.jti });
      return;
    }
    save();
    sound(d.status === 'rejected' ? 'bad' : 'notify');
    emit('decision', d);
    if (U.screen === 'home' || U.screen === 'sending') go('home');
  }

  /* ---------- الشاشات ---------- */
  function view() {
    if (U.screen === 'working') return vWorking();
    if (!W || !W.onboarded) {
      if (U.screen === 'nafath') return vNafath();
      if (U.screen === 'working') return vWorking();
      return vIntro();
    }
    switch (U.screen) {
      case 'request': return vRequest();
      case 'consent': return vConsent();
      case 'sending': return vSending();
      case 'pass': return vPass();
      case 'receipts': return shell(vReceipts());
      case 'settings': return shell(vSettings());
      default: return shell(vHome());
    }
  }

  function vIntro() {
    const s = L.intro[U.intro];
    return html`<section class="w-intro">
      <div class="w-intro-art" aria-hidden="true"><span class="orbit"></span><span class="orbit o2"></span>${icon(s.ic, 54)}</div>
      <div class="w-intro-txt"><h1>${T(s.t)}</h1><p>${T(s.p)}</p></div>
      <div class="dots" aria-hidden="true">${L.intro.map((_, i) => html`<i class="${i === U.intro ? 'on' : ''}"></i>`)}</div>
      <div class="w-actions">
        <button class="btn primary wide" data-a="introNext" type="button">${U.intro < 2 ? T(['التالي', 'Next']) : T(['التوثيق عبر نفاذ', 'Verify with Nafath'])}</button>
        ${U.intro < 2 ? html`<button class="btn link" data-a="introSkip" type="button">${T(['تخطَّ', 'Skip'])}</button>` : html`<small class="muted center">${T(['نفاذ هنا محاكاة لأغراض العرض', 'Nafath is simulated for this demo'])}</small>`}
      </div>
    </section>`;
  }

  function vNafath() {
    return html`<section class="w-nafath">
      <header class="w-head"><button class="iconbtn" data-a="back" data-to="intro" aria-label="${T(['رجوع', 'Back'])}">${icon('back')}</button><h2>${T(['التوثيق عبر نفاذ', 'Verify with Nafath'])}</h2></header>
      <label class="field nf-name">${T(['اسمك الكامل كما في الهوية', 'Your full name as on your ID'])}
        <input name="fullName" autocomplete="name" maxlength="60" value="${U.nf.name || ''}" placeholder="${T(['مثال: سارة محمد القحطاني', 'e.g. Sara Mohammed Alqahtani'])}"></label>
      <p class="small muted">${T(['في التطبيق الحقيقي الاسم يجي من نفاذ نفسه. هنا تكتبه أنت للتجربة.', 'In the real app the name comes from Nafath itself. Here you type it for the demo.'])}</p>
      <p class="muted">${T(['افتح تطبيق نفاذ واختر الرقم الظاهر هنا.', 'Open the Nafath app and pick the number shown here.'])}</p>
      <div class="nf-code num" aria-live="polite">${fmtNum(U.nf.code)}</div>
      <div class="nf-app">
        <div class="nf-app-h"><span>${T(['تطبيق نفاذ', 'Nafath app'])}</span><span class="chip">${T(['محاكاة', 'Simulated'])}</span></div>
        <p>${T(['طلب تحقق من Zero Pass. اختر الرقم المطابق.', 'Verification request from Zero Pass. Pick the matching number.'])}</p>
        <div class="nf-nums">${U.nf.opts.map(n => html`<button type="button" class="nf-num num" data-a="nfPick" data-n="${n}">${fmtNum(n)}</button>`)}</div>
        <p class="err" role="alert">${U.err}</p>
      </div>
    </section>`;
  }

  function vWorking() {
    const steps = [['التحقق من هويتك عبر نفاذ', 'Verifying you with Nafath'], ['إنشاء مفتاحك السري داخل الجوال', 'Creating your private key on this phone'], ['إصدار هويتك الرقمية', 'Issuing your digital ID']];
    return html`<section class="w-working center">
      <div class="keyforge" aria-hidden="true">${icon('key', 40)}</div>
      <h2>${T(['جاري تجهيز محفظتك', 'Setting up your wallet'])}</h2>
      <ol class="seq">${steps.map((s, i) => html`<li class="${i < U.step ? 'done' : i === U.step ? 'active' : ''}"><i>${i < U.step ? icon('check', 14) : ''}</i>${T(s)}</li>`)}</ol>
      <p class="muted small">${T(['المفتاح الخاص يتولد داخل المتصفح ومحمي من التصدير، فما يقدر أحد ينسخه.', 'The private key is generated inside the browser and marked non-exportable, so it cannot be copied.'])}</p>
    </section>`;
  }

  function shell(inner) {
    const tabs = [['home', 'layers', ['تصاريحي', 'Passes']], ['receipts', 'receipt', ['المشاركة', 'Sharing']], ['settings', 'settings', ['الإعدادات', 'Settings']]];
    const cur = U.screen === 'receipts' || U.screen === 'settings' ? U.screen : 'home';
    return html`<div class="w-shell">
      <header class="w-top">
        <div class="w-brand">${MARK(22)}<b>Zero Pass</b></div>
        <div class="w-top-r"><span class="netdot" data-net title=""></span><span class="w-code" dir="ltr">${W.code}</span></div>
      </header>
      <main class="w-main">${inner}</main>
      <nav class="w-tabs" aria-label="${T(['أقسام المحفظة', 'Wallet sections'])}">${tabs.map(([k, ic, l]) => html`<button type="button" data-a="tab" data-to="${k}" class="${cur === k ? 'on' : ''}" ${cur === k ? raw('aria-current="page"') : ''}>${icon(ic, 22)}<span>${T(l)}</span></button>`)}</nav>
    </div>`;
  }

  function vHome() {
    const invites = W.invites.filter(i => i.status === 'new');
    const reqs = W.requests.filter(r => r.status !== 'approved' && Date.now() - r.at < 6 * 3600e3).slice(0, 1);
    const act = W.passes.filter(p => ['active', 'upcoming'].includes(passState(p)));
    const old = W.passes.filter(p => !['active', 'upcoming'].includes(passState(p)));
    return html`
      <div class="w-hello"><p class="muted">${T(['أهلًا', 'Hello'])}</p><h1>${me().firstName}</h1><span class="vbadge">${icon('shieldok', 16)}${T(['هوية موثّقة عبر نفاذ', 'Verified with Nafath'])}</span></div>
      ${vVerify()}
      ${bus && bus.room === 'LOCAL' && !inArtifact() ? html`<section class="w-card w-join">
        <div class="w-card-h">${icon('present', 18)}<b>${T(['تنضم لعرض حي؟', 'Joining a live demo?'])}</b></div>
        <p class="small muted">${T(['اكتب رمز الغرفة الظاهر على شاشة العرض.', 'Type the room code shown on the presenter screen.'])}</p>
        <div class="row"><input name="roomcode" maxlength="8" dir="ltr" autocapitalize="characters" autocomplete="off" spellcheck="false" aria-label="${T(['رمز الغرفة', 'Room code'])}"><button class="btn primary" data-a="joinRoom" type="button">${T(['انضم', 'Join'])}</button></div>
      </section>` : ''}
      ${invites.map(i => html`<article class="w-card invite">
        <div class="w-card-h">${icon('bell', 18)}<b>${T(['دعوة من {c}', 'Invite from {c}'], { c: T(COMPANY.name) })}</b></div>
        <p>${T(['{h} يدعوك: {p} في {b}، {z}.', '{h} invites you: {p} at {b}, {z}.'], { h: T(i.host), p: T(PURPOSES[i.details.purpose] || PURPOSES.meet), b: bName(i.details.branch), z: zName(i.details.zone) })}</p>
        <p class="muted small">${i.details.sched ? T(['تصريح متكرر لمدة {w} أسابيع', 'Recurring pass for {w} weeks'], { w: fmtNum(i.details.weeks || 4) }) : T(['المدة: {d}', 'Duration: {d}'], { d: fmtDur(i.details.durH * 3600e3) })}</p>
        <div class="row"><button class="btn primary" data-a="reviewInvite" data-id="${i.id}" type="button">${T(['راجع واقبل', 'Review and accept'])}</button><button class="btn ghost" data-a="declineInvite" data-id="${i.id}" type="button">${T(['اعتذر', 'Decline'])}</button></div>
      </article>`)}
      ${reqs.map(r => html`<article class="w-card w-req ${r.status}">
        <div class="w-card-h">${icon({ pending: 'clock', rejected: 'ban', unsent: 'wifioff' }[r.status] || 'info', 18)}<b>${T(REQ_HEAD[r.status] || REQ_HEAD.returned, { c: T(COMPANY.name) })}</b></div>
        <p class="muted small">${bName(r.branch)}${sep()}${T(PURPOSES[r.purpose])} <span dir="ltr">${r.id}</span></p>
        ${r.reason ? html`<p class="note bad">${T(r.reason)}</p>` : ''}
        ${r.status === 'pending' ? html`<div class="pending-bar" aria-hidden="true"><i></i></div>` : ''}
        ${r.status === 'unsent' ? html`<p class="note warn">${icon('info', 16)}<span>${T(['ما تأكدنا إن الطلب وصل الشركة. تأكد من الشبكة وأعد الإرسال.', 'We could not confirm the company received it. Check your network and send again.'])}</span></p><button class="btn primary" data-a="resend" data-id="${r.id}" type="button">${T(['أعد الإرسال', 'Send again'])}</button>` : ''}
        ${r.status === 'returned' ? html`<button class="btn primary" data-a="retry" data-id="${r.id}" type="button">${T(['عدّل وأرسل من جديد', 'Edit and resend'])}</button>` : ''}
      </article>`)}
      ${act.filter(p => passState(p) === 'active' && p.c.exp * 1000 - Date.now() < 30 * 60e3).map(p => html`<p class="note warn">${icon('clock', 16)}<span>${T(['تصريح {b} ينتهي خلال {d}', 'Your {b} pass ends in {d}'], { b: bName(p.c.b), d: fmtDur(p.c.exp * 1000 - Date.now()) })}</span></p>`)}
      ${act.length ? html`<h2 class="w-sec">${T(['تصاريحك', 'Your passes'])}</h2><div class="w-passes">${act.map(p => html`<button type="button" class="passbtn" data-a="openPass" data-id="${p.c.jti}" aria-label="${T(['افتح التصريح', 'Open pass'])} ${p.c.jti}">${passCard(p.c, { state: passState(p), seed: p.jws.split('.')[2] })}</button>`)}</div>`
        : !invites.length && !reqs.length ? html`<div class="empty"><div class="empty-art" aria-hidden="true">${icon('layers', 40)}</div><h2>${T(['ما عندك تصاريح بعد', 'No passes yet'])}</h2><p class="muted">${T(['اطلب تصريح دخول بنفسك، أو انتظر دعوة من الجهة اللي بتزورها.', 'Request an entry pass, or wait for an invite from the place you are visiting.'])}</p></div>` : ''}
      <button class="btn primary wide" data-a="newRequest" type="button">${icon('plus', 18)}${T(['اطلب تصريح دخول', 'Request an entry pass'])}</button>
      ${old.length ? html`<details class="w-old"><summary>${T(['المنتهية والملغاة ({n})', 'Expired and revoked ({n})'], { n: fmtNum(old.length) })}</summary><div class="w-passes">${old.map(p => html`<button type="button" class="passbtn" data-a="openPass" data-id="${p.c.jti}">${passCard(p.c, { state: passState(p), seed: p.jws.split('.')[2] })}</button>`)}</div></details>` : ''}`;
  }

  function vRequest() {
    const f = U.form;
    return html`<section class="w-flow">
      <header class="w-head"><button class="iconbtn" data-a="back" data-to="home" aria-label="${T(['رجوع', 'Back'])}">${icon('back')}</button><h2>${T(['طلب تصريح دخول', 'Request an entry pass'])}</h2></header>
      <div class="w-to"><span class="cobadge">${T(COMPANY.mark)}</span><div><b>${T(COMPANY.name)}</b><small class="muted">${T(['3 فروع', '3 branches'])}</small></div></div>
      <fieldset><legend>${T(['أنا', 'I am a'])}</legend>${optGroup('role', [['visitor', T(VTYPES.v)], ['contractor', T(VTYPES.c)]], f.role, { cls: 'two' })}</fieldset>
      <fieldset><legend>${T(['الفرع', 'Branch'])}</legend>${optGroup('branch', Object.keys(BRANCHES).map(k => [k, bName(k)]), f.branch, { cls: 'three' })}</fieldset>
      <fieldset><legend>${T(['سبب الزيارة', 'Purpose'])}</legend>${optGroup('purpose', Object.keys(PURPOSES).map(k => [k, T(PURPOSES[k])]), f.purpose, { cls: 'three' })}</fieldset>
      <p class="hint">${icon('info', 16)}${T(['ما تحتاج تكتب اسمك ولا رقم هويتك. أنت تختار في الخطوة الجاية وش يوصل منها.', 'No need to type your name or ID number. Next, you choose exactly what is shared.'])}</p>
      <button class="btn primary wide" data-a="toConsent" type="button">${T(['التالي: راجع وش بيوصل', 'Next: review what is shared'])}</button>
    </section>`;
  }

  function vConsent() {
    const f = U.form, inv = U.ctx?.invite;
    const role = inv ? inv.details.vtype : f.role;
    return html`<section class="w-flow consent">
      <header class="w-head"><button class="iconbtn" data-a="back" data-to="${inv ? 'home' : 'request'}" aria-label="${T(['رجوع', 'Back'])}">${icon('back')}</button><h2>${T(['وش بيوصل لـ{c}؟', 'What {c} receives'], { c: T(COMPANY.name) })}</h2></header>
      <p class="muted">${T(['ما يرسل شي قبل موافقتك.', 'Nothing is sent until you agree.'])}</p>
      ${vVerify()}
      ${U.retry ? html`<p class="note bad">${icon('info', 16)}<span>${T(['الشركة رجّعت طلبك السابق: {r}', 'Your last request was returned: {r}'], { r: T(U.retry) })}</span></p>` : ''}
      <div class="flows" data-flows>
        <ul class="share-yes">
          <li class="fchip yes" data-fly>${icon('shieldok', 16)}<span>${T(['هويتك موثّقة عبر نفاذ', 'Verified by Nafath'])}<small>${T(['تتأكد الشركة من ختم نفاذ بدون رقم الهوية', 'Checked from Nafath’s seal, without your ID number'])}</small></span></li>
          <li class="fchip yes" data-fly>${icon('users', 16)}<span>${T(['اسمك', 'Your name'])}
            <span class="nm-opts" role="radiogroup" aria-label="${T(['الاسم', 'Name'])}">
              <label><input type="radio" name="nm" value="full" ${f.shareFull ? raw('checked') : ''}><span>${me().fullName}</span></label>
              <label><input type="radio" name="nm" value="first" ${!f.shareFull ? raw('checked') : ''}><span>${T(['{n} فقط', '{n} only'], { n: me().firstName })}</span></label>
            </span></span></li>
          ${role === 'contractor' ? html`<li class="fchip yes" data-fly>${icon('doc', 16)}<span>${T(['إثبات عمل: {r} لدى {e}', 'Employment: {r} at {e}'], { r: T(JOB.role), e: T(JOB.employer) })}<small>${W.flags.empExpired ? T(['تنبيه: إثبات العمل منتهي', 'Note: this proof has expired']) : T(['مختوم من شركتك. رقمك الوظيفي ما يوصل', 'Sealed by your employer. Your staff number stays hidden'])}</small></span></li>` : ''}
          <li class="fchip yes" data-fly>${icon('pin', 16)}<span>${inv ? html`${bName(inv.details.branch)}${sep()}${zName(inv.details.zone)}` : html`${bName(f.branch)}${sep()}${T(PURPOSES[f.purpose])}`}</span></li>
        </ul>
        <p class="lbl">${T(['ما يوصل أبدًا', 'Never shared'])}</p>
        <ul class="share-no">${[['رقم الهوية', 'ID number'], ['تاريخ الميلاد', 'Birth date'], ['رقم الجوال', 'Phone number'], ['صورة الهوية', 'ID photo'], ['العنوان', 'Address']].map(x => html`<li class="fchip no" data-stay>${icon('lock', 14)}${T(x)}</li>`)}</ul>
      </div>
      ${lensBlock(T(['وش بيتوقّع بالضبط', 'What gets signed']), { aud: 'rawasi', kind: inv ? 'invite' : 'request', role, branch: inv ? inv.details.branch : f.branch, nid: 'SD-JWT + ' + (f.shareFull ? 'fullName' : 'firstName') + ' disclosure', emp: role === 'contractor' ? 'SD-JWT + employer, role' : undefined, nonce: '← ' + T(['من الشركة', 'from the company']), exp: '+300s' }, T(['الطلب كامل موقّع بمفتاح خاص بهذه الشركة فقط، فأي تعديل عليه يكسر التوقيع.', 'The whole request is signed with a key used only for this company, so any change breaks the signature.']))}
      <p class="err" role="alert">${U.err}</p>
      <button class="btn primary wide" data-a="send" type="button" ${U.busy || !company ? raw('disabled') : ''}>${icon('send', 18)}${inv ? T(['اقبل الدعوة وأرسل', 'Accept and send']) : T(['أرسل الطلب', 'Send request'])}</button>
    </section>`;
  }

  /** "تأكد إنك تكلم الشركة الصحيحة": الزائر يقارن رمز الشركة مع شاشتها، مثل رمز اقتران البلوتوث. */
  function vVerify() {
    if (company) return '';
    if (U.trustRefused && !U.cands.length) return html`<p class="note bad">${icon('ban', 16)}<span>${T(['لا ترسل بياناتك. اطلب من المنظم رابط الانضمام، أو امسح الرمز من شاشة العرض.', 'Do not send your data. Ask the organiser for the join link, or scan the code on the presenter screen.'])}</span></p>`;
    if (!U.cands.length) return html`<p class="note">${icon('clock', 16)}<span>${T(['جاري التواصل مع الشركة…', 'Reaching the company…'])}</span></p>`;
    return html`<section class="w-card verify" aria-live="polite">
      <div class="w-card-h">${icon('shieldok', 18)}<b>${T(['تأكد إنك تكلم الشركة الصحيحة', 'Confirm this is the right company'])}</b></div>
      <p class="small muted">${T(['قارن الرقم هنا بـ«رمز الشركة» المكتوب على شاشة الشركة. لو نفسه، اضغط نعم.', 'Compare this number with the “Company code” on the company screen. If it matches, tap yes.'])}</p>
      ${U.cands.length > 1 ? html`<p class="note warn">${icon('info', 16)}<span>${T(['وصل أكثر من رمز. اختر اللي يطابق الشاشة بالضبط.', 'More than one code arrived. Pick the one that matches the screen exactly.'])}</span></p>` : ''}
      ${U.cands.map(c => html`<div class="vcode"><b class="num" dir="ltr" data-vcode>${shortCode(c.tp)}</b><button class="btn primary" data-a="trustYes" data-tp="${c.tp}" type="button">${icon('check', 18)}${T(['نعم، نفس الرمز', 'Yes, it matches'])}</button></div>`)}
      <button class="btn link" data-a="trustNo" type="button">${T(['لا، الرمز مختلف', 'No, it is different'])}</button>
    </section>`;
  }

  function vSending() {
    const steps = [['طلب رمز تحقق لمرة وحدة من الشركة', 'Getting a one-time code from the company'], ['توقيع الطلب بمفتاحك', 'Signing the request with your key'], ['الإرسال', 'Sending']];
    return html`<section class="w-working center">
      <div class="keyforge sending" aria-hidden="true">${icon('send', 36)}</div>
      <h2>${T(['جاري الإرسال', 'Sending'])}</h2>
      <ol class="seq">${steps.map((s, i) => html`<li class="${i < U.step ? 'done' : i === U.step ? 'active' : ''}"><i>${i < U.step ? icon('check', 14) : ''}</i>${T(s)}</li>`)}</ol>
    </section>`;
  }

  function vPass() {
    const p = W.passes.find(x => x.c.jti === U.sel);
    if (!p) return shell(vHome());
    const st = passState(p);
    const fresh = p.fresh;
    p.fresh = false;
    return html`<section class="w-flow w-passview">
      <header class="w-head"><button class="iconbtn" data-a="back" data-to="home" aria-label="${T(['رجوع', 'Back'])}">${icon('back')}</button><h2>${T(['تصريح الدخول', 'Entry pass'])}</h2></header>
      ${fresh ? html`<p class="arrived">${icon('spark', 18)}${T(['وصلك تصريح جديد، مختوم من {c}', 'New pass, sealed by {c}'], { c: T(COMPANY.name) })}</p>` : ''}
      <div class="stage-card ${fresh ? 'stamping' : ''}">${passCard(p.c, { state: st, seed: p.jws.split('.')[2] })}</div>
      ${st === 'active' ? html`<button class="btn primary wide big" data-a="showQR" type="button">${icon('qr', 20)}${T(['اعرض الرمز للبوابة', 'Show code at the gate'])}</button>`
        : html`<p class="note bad">${st === 'revoked' ? T(['الشركة ألغت هذا التصريح.', 'The company revoked this pass.']) : st === 'suspended' ? T(['التصريح معلّق: الحارس ما قدر يطابق الهوية. تواصل مع مضيفك.', 'Pass suspended: the guard could not match the ID. Contact your host.']) : st === 'expired' ? T(['انتهت مدة هذا التصريح.', 'This pass has expired.']) : T(['التصريح يبدأ لاحقًا.', 'This pass starts later.'])}</p>`}
      <ul class="facts">
        <li>${icon('shieldok', 16)}${T(['مختوم بمفتاح {c}. البوابة تفحصه وتتأكد من الشركة إنه ما انستخدم في بوابة ثانية.', 'Sealed with {c}’s key. The gate checks it and confirms with the company it was not used at another gate.'], { c: T(COMPANY.name) })}</li>
        <li>${icon('key', 16)}${T(['مربوط بمفتاح في هذا الجوال، فنسخه لجوال ثاني ما يفيد.', 'Bound to a key on this phone, so copying it elsewhere does not work.'])}</li>
        <li>${icon('users', 16)}${T(['الحارس يطابق اسمك مع هويتك بعينه. لو أحد استخدم رمزك، الاسم ما بيطابق.', 'The guard matches your name with your ID by eye. If someone else uses your code, the name will not match.'])}</li>
        <li>${icon('eyeoff', 16)}${T(['التصريح نفسه ما فيه اسمك ولا رقم هويتك.', 'The pass itself contains neither your name nor your ID number.'])}</li>
      </ul>
      ${lensBlock(T(['محتوى التصريح (JWS)', 'Pass contents (JWS)']), decodeJws(p.jws), T(['t النوع، b الفرع، z المكان، s رقمه في قائمة الإلغاء، k المفتاح العام للحامل.', 't type, b branch, z area, s status-list index, k holder public key.']))}
    </section>${U.qr ? vQR(p) : ''}`;
  }

  function vQR(p) {
    return html`<div class="qrsheet" role="dialog" aria-modal="true" aria-label="${T(['رمز الدخول', 'Entry code'])}">
      <div class="qrsheet-in">
        <header class="row between"><b>${bName(p.c.b)}</b><button class="iconbtn light" data-a="closeQR" aria-label="${T(['إغلاق', 'Close'])}">${icon('x')}</button></header>
        <div class="qrframe ${U.qr.hidden ? 'veiled' : ''}">
          <div class="qrlive" aria-hidden="true"></div>
          <div class="qrbox" data-qr>${U.qr.code ? qrSvg(U.qr.code, { size: 260 }) : ''}</div>
          <div class="qrveil">${icon('eyeoff', 28)}<span>${T(['الرمز مخفي لما تطلع من التطبيق', 'Code hidden while the app is in the background'])}</span></div>
        </div>
        <div class="qrmeta">
          <svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.5"/><circle cx="18" cy="18" r="15.5" class="run" data-ring/></svg>
          <span data-left aria-live="off"></span>
        </div>
        <p class="qrnote">${T(['الرمز يتجدد كل 15 ثانية، وصلاحيته 30 ثانية فقط. لو أحد صوّره، ما يقدر يستخدمه.', 'The code refreshes every 15 seconds and works for 30. A photo of it is useless to anyone else.'])}</p>
        <button class="btn dark wide" data-a="tap" type="button">${icon('scan', 18)}${T(['قرّب من البوابة', 'Tap on the gate'])}<small>${T(['محاكاة NFC', 'NFC simulation'])}</small></button>
        ${lensBlock(T(['الرمز الحالي', 'Current code']), U.qr.code ? { length: U.qr.code.length, ts: U.qr.ts, kb: short(U.qr.code.split('.')[4], 10) } : {}, T(['ZP1.<التصريح>.<ختم الشركة>.<{p,ts}>.<توقيع الجوال>', 'ZP1.<pass>.<company seal>.<{p,ts}>.<phone signature>']))}
      </div>
    </div>`;
  }

  function vReceipts() {
    return html`<h1 class="w-title">${T(['سجل المشاركة', 'Sharing history'])}</h1>
      <p class="muted">${T(['كل مرة شاركت فيها بياناتك: وش شاركت، ومع مين، ومتى.', 'Every time you shared data: what, with whom, and when.'])}</p>
      ${W.receipts.length ? html`<ul class="receipts">${W.receipts.map(r => html`<li class="receipt ${r.withdrawn ? 'withdrawn' : ''}">
        <div class="row between"><b>${T(COMPANY.name)}</b><small class="muted">${fmtDayTime(r.at)}</small></div>
        <p class="small">${T(r.kind === 'invite' ? ['قبول دعوة', 'Invite accepted'] : ['طلب تصريح', 'Pass request'])}${sep()}${bName(r.branch)}</p>
        <div class="chips">${r.fields.map(f => html`<span class="chip">${T(REQ_FIELDS[f] || [f, f])}</span>`)}${r.emp ? html`<span class="chip">${T(['إثبات العمل', 'Employment'])}</span>`: ''}<span class="chip ok">${T(['التحقق من نفاذ', 'Nafath check'])}</span></div>
        ${r.withdrawn ? html`<p class="note ${r.withdrawn === 'confirmed' ? 'ok' : ''}">${r.withdrawn === 'confirmed' ? T(['سحبت موافقتك، والشركة أكدت حذف اسمك.', 'Consent withdrawn. The company confirmed it deleted your name.']) : T(['أرسلت طلب سحب الموافقة…', 'Withdrawal sent…'])}</p>`
          : html`<button class="btn ghost sm" data-a="withdraw" data-id="${r.requestId}" type="button">${T(['اسحب موافقتي واحذف اسمي', 'Withdraw consent and delete my name'])}</button>`}
      </li>`)}</ul>` : html`<div class="empty"><div class="empty-art" aria-hidden="true">${icon('receipt', 36)}</div><p class="muted">${T(['ما شاركت بياناتك مع أحد بعد.', 'You have not shared data with anyone yet.'])}</p></div>`}`;
  }

  function vSettings() {
    const rel = W.rel.rawasi;
    return html`<h1 class="w-title">${T(['الإعدادات', 'Settings'])}</h1>
      <ul class="settings">
        <li><span>${icon('globe', 18)}${T(['اللغة', 'Language'])}</span><button class="btn ghost sm" data-a="lang" type="button">${lang() === 'ar' ? 'English' : 'العربية'}</button></li>
        <li><span>${icon(isMuted() ? 'mute' : 'sound', 18)}${T(['الأصوات', 'Sounds'])}</span><button class="switch ${!isMuted() ? 'on' : ''}" role="switch" aria-checked="${!isMuted() ? 'true' : 'false'}" aria-label="${T(['الأصوات', 'Sounds'])}" data-a="mute" type="button"><i></i></button></li>
        <li><span>${icon('lens', 18)}${T(['العدسة التقنية', 'Tech lens'])}</span><button class="switch ${lensOn() ? 'on' : ''}" role="switch" aria-checked="${lensOn() ? 'true' : 'false'}" aria-label="${T(['العدسة التقنية', 'Tech lens'])}" data-a="lens" type="button"><i></i></button></li>
      </ul>
      <section class="w-card">
        <div class="w-card-h">${icon('shieldok', 18)}<b>${T(['الشركة اللي تتعامل معها', 'The company you deal with'])}</b></div>
        ${W.pin ? html`<p class="small">${T(COMPANY.name)}: <code dir="ltr">${short(W.pin, 10)}</code> ${company ? html`<span class="chip ok">${T(['متحقق', 'Verified'])}</span>` : ''}</p>` : html`<p class="small muted">${T(['ما تم التحقق من الشركة بعد. امسح رمز الانضمام، أو أكّد رمز الشركة من الصفحة الرئيسية.', 'The company is not verified yet. Scan the join code, or confirm the company code on the home screen.'])}</p>`}
      </section>
      <section class="w-card">
        <div class="w-card-h">${icon('key', 18)}<b>${T(['مفاتيحك', 'Your keys'])}</b></div>
        <p class="small muted">${T(['لكل شركة مفتاح مستقل، فالشركات ما تقدر تربط زياراتك ببعض. المفاتيح الخاصة محمية من التصدير.', 'Each company gets its own key, so companies cannot link your visits. Private keys cannot be exported.'])}</p>
        ${rel ? html`<p class="small">${T(COMPANY.name)}: <code dir="ltr">${short(rel.tp, 10)}</code></p>` : html`<p class="small muted">${T(['ما فيه مفاتيح بعد.', 'No keys yet.'])}</p>`}
      </section>
      <button class="btn danger wide" data-a="wipe" type="button">${icon('reset', 18)}${T(['احذف المحفظة وابدأ من جديد', 'Delete wallet and start over'])}</button>`;
  }

  /* ---------- الرسم ---------- */
  function render() {
    root.innerHTML = String(view());
    cleanupTilt(); cleanupTilt = attachTilt(root);
    paintStatus();
    if (U.screen === 'pass' && U.qr) paintRing();
  }
  function paintStatus() {
    const d = root.querySelector('[data-net]');
    if (!d || !bus) return;
    d.dataset.s = bus.status;
    d.title = { online: T(['متصل', 'Online']), offline: T(['غير متصل', 'Offline']), local: T(['هذا الجهاز فقط', 'This device only']), connecting: T(['جاري الاتصال', 'Connecting']) }[bus.status] || '';
  }

  /* ---------- رمز البوابة المتجدد ---------- */
  async function refreshQR() {
    const p = W.passes.find(x => x.c.jti === U.sel);
    if (!p || !U.qr) return;
    const ts = nowSec();
    U.qr.code = await presentPass(W.rel.rawasi.priv, p.jws, ts);
    U.qr.ts = ts;
    U.qr.until = Date.now() + 15000;
    const box = root.querySelector('[data-qr]');
    if (box) box.innerHTML = String(qrSvg(U.qr.code, { size: 260 }));
    else render();
    paintRing(true);
  }
  function paintRing(restart) {
    const ring = root.querySelector('[data-ring]');
    if (ring && restart) { ring.style.animation = 'none'; void ring.getBoundingClientRect(); ring.style.animation = ''; }
    const left = root.querySelector('[data-left]');
    if (left && U.qr) left.textContent = T(['يتجدد خلال {n} ث', 'Refreshes in {n}s'], { n: fmtNum(Math.max(0, Math.ceil((U.qr.until - Date.now()) / 1000))) });
  }
  async function openQR() {
    U.qr = { code: '', hidden: false };
    render();
    await refreshQR();
    clearInterval(qrTimer); clearInterval(clockTimer);
    qrTimer = setInterval(refreshQR, 15000);
    clockTimer = setInterval(paintRing, 1000);
    try { wake = await navigator.wakeLock?.request('screen'); } catch (e) {}
    emit('qr', {});
  }
  function closeQR() {
    clearInterval(qrTimer); clearInterval(clockTimer);
    U.qr = null;
    try { wake && wake.release(); } catch (e) {}
    wake = null;
    render();
  }
  const onVis = () => {
    if (!U.qr) return;
    U.qr.hidden = document.hidden;
    const f = root.querySelector('.qrframe');
    if (f) f.classList.toggle('veiled', document.hidden);
    if (!document.hidden) refreshQR();
  };
  document.addEventListener('visibilitychange', onVis);

  /* ---------- الأفعال ---------- */
  /** الاسم المكتوب: كلمتين على الأقل، حروف (عربي أو إنجليزي) ومسافات وشرطة وفاصلة عليا فقط. */
  function parseName(raw) {
    const full = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!/^[\p{L}\p{M}' .-]{3,60}$/u.test(full)) return null;
    const parts = full.split(' ').filter(Boolean);
    if (parts.length < 2) return null;
    return { fullName: full, firstName: parts[0] };
  }
  async function startNafath() {
    const code = 10 + Math.floor(Math.random() * 90);
    const opts = new Set([code]);
    while (opts.size < 3) opts.add(10 + Math.floor(Math.random() * 90));
    U.nf = { code, opts: [...opts].sort(() => Math.random() - 0.5), name: U.nf?.name || '' };
    go('nafath');
  }
  async function pickNafath(n) {
    const person = parseName(U.nf.name);
    if (!person) { U.err = T(['اكتب اسمك الكامل: الاسم الأول واسم العائلة على الأقل، حروف فقط.', 'Type your full name: at least first and family name, letters only.']); render(); root.querySelector('[name="fullName"]')?.focus(); sound('bad'); return; }
    if (n !== U.nf.code) { U.err = T(['الرقم غير مطابق. اختر الرقم الظاهر فوق.', 'That number does not match. Pick the one shown above.']); render(); sound('bad'); return; }
    U.step = 0; go('working');
    await sleep(800); U.step = 1; render();
    W = { v: 2, code: 'ZP-' + randomCode(4), onboarded: false, createdAt: Date.now(), pin: ck || null, person, rel: {}, passes: [], requests: [], invites: [], receipts: [], flags: {} };
    await ensureRel();
    await sleep(700); U.step = 2; render();
    await sleep(600); U.step = 3; render();
    W.onboarded = true;
    await save();
    startBus();
    await sleep(350);
    emit('onboarded', { code: W.code });
    go('home');
  }

  async function send() {
    if (U.busy) return;
    U.busy = true;
    const inv = U.ctx?.invite;
    const f = U.form;
    const role = inv ? inv.details.vtype : f.role;
    const branch = inv ? inv.details.branch : f.branch;
    const purpose = inv ? inv.details.purpose : f.purpose;
    // حركة البيانات: المسموح يطير، والممنوع يبقى
    root.querySelector('[data-flows]')?.classList.add('flying');
    sound('tick');
    await sleep(reducedMotion() ? 100 : 1100);
    U.step = 0; go('sending');
    try {
      // ما نرسل الاسم لشركة ما تأكدنا من مفتاحها
      if (!company) {
        bus.send('trust-req', {}, 'company');
        await sleep(1500);
        if (!company) throw Object.assign(new Error('untrusted'), { code: 'untrusted' });
      }
      const rel = await ensureRel();
      const ch = inv ? { nonce: inv.nonce, aud: inv.aud } : await challenge();
      U.step = 1; render(); await sleep(450);
      const fields = f.shareFull ? ['fullName'] : ['firstName'];
      const id = 'REQ-' + randomCode(5);
      const body = {
        id, aud: ch.aud, nonce: ch.nonce, kind: inv ? 'invite' : 'request', ...(inv ? { invite: inv.id } : {}),
        role, branch, purpose, nid: presentSd(rel.nid, fields), ...(role === 'contractor' ? { emp: presentSd(rel.emp, ['employer', 'role']) } : {})
      };
      const jws = await signRequest(rel.priv, rel.jwk, body, nowSec());
      U.step = 2; render();
      // الطلب فيه الاسم، فينقفل في ظرف لصندوق الشركة: المُرحّل وباقي الغرفة ما يشوفونه
      const payload = { sealed: await seal(company.box, { jws, wallet: W.code }, 'request'), wallet: W.code };
      const rec = { id, at: Date.now(), role, branch, purpose, status: 'pending', invite: inv?.id, acked: false, payload };
      W.requests.unshift(rec);
      const sent = await bus.send('request', payload, 'company');
      if (!sent.delivered) throw Object.assign(new Error('offline'), { code: 'offline', rec });
      resendUntilAck(rec);
      W.receipts.unshift({ requestId: id, at: Date.now(), kind: inv ? 'invite' : 'request', branch, fields, emp: role === 'contractor', hash: await fingerprint(body) });
      if (inv) { const i = W.invites.find(x => x.id === inv.id); if (i) i.status = 'accepted'; }
      await save();
      await sleep(400);
      U.step = 3;
      emit('request', { id, role, branch });
      U.busy = false; U.ctx = null; U.retry = null;
      if (U.screen === 'sending') go('home');
    } catch (e) {
      U.busy = false;
      if (e.rec) { W.requests = W.requests.filter(x => x !== e.rec); save(); } // ما وصل المُرحّل أصلًا: كأنه ما انرسل
      const err = e.code === 'untrusted'
        ? T(['تأكد من رمز الشركة أول، وبعدها أرسل.', 'Confirm the company code first, then send.'])
        : e.code === 'offline' || bus.status === 'offline'
          ? T(['ما فيه اتصال بالإنترنت. تأكد من الشبكة وأرسل مرة ثانية.', 'No internet connection. Check your network and send again.'])
          : T(['الشركة ما ردّت. تأكد إن بوابة الشركة مفتوحة وجرّب مرة ثانية.', 'The company did not respond. Make sure the company portal is open, then try again.']);
      go('consent', { err }); // go يصفّر الخطأ لو ما مررناه، فكانت الرسالة ما تبان أبدًا
    }
  }

  /**
   * الطلب وصل المُرحّل، بس هل وصل الشركة؟ ننتظر تأكيدها (request-ack)، ونعيد نفس الطلب كل 4 ثوان
   * لين 5 مرات. الشركة تتعرف على المكرر برقمه وترد بحالته بدون ما تنشئه مرة ثانية.
   * لو ما وصل تأكيد، الطلب يصير "ما وصل" مع زر إعادة، والمزامنة تكمل تسأل عنه.
   */
  function resendUntilAck(rec, tries = 0) {
    setTimeout(() => {
      const r = W?.requests.find(x => x.id === rec.id);
      if (!r || r.acked || r.status !== 'pending' && r.status !== 'unsent') return;
      if (tries >= 5) { r.status = 'unsent'; save(); refresh(); return; }
      bus.send('request', r.payload, 'company');
      resendUntilAck(rec, tries + 1);
    }, 4000);
  }

  async function withdraw(requestId) {
    const r = W.receipts.find(x => x.requestId === requestId);
    const rel = W.rel.rawasi;
    if (!r || !rel) return;
    const jws = await jwsSign(rel.priv, { typ: 'zp-withdraw' }, { rid: requestId, iat: nowSec() });
    r.withdrawn = 'sent';
    await save();
    bus.send('withdraw', { requestId, jws }, 'company');
    render();
  }

  const actions = {
    introNext: () => U.intro < 2 ? (U.intro++, vt(render)) : (askMotion(), startNafath()),
    introSkip: () => { U.intro = 2; vt(render); },
    back: a => { if (a.dataset.to === 'home') U.ctx = null; go(a.dataset.to); },
    nfPick: a => pickNafath(+a.dataset.n),
    trustYes: a => {
      const t = U.cands.find(c => c.tp === a.dataset.tp);
      if (!t) return;
      W.pin = t.tp; company = t; U.cands = []; U.trustRefused = false;
      for (const p of W.passes) p.revoked = !!getBit(t.status.bits, p.c.s);
      save(); sound('ok'); toast(T(['تم التحقق من {c}', '{c} verified'], { c: T(COMPANY.name) }), 'ok'); render();
    },
    trustNo: () => { U.cands.forEach(c => U.refused.add(c.tp)); U.cands = []; U.trustRefused = true; render(); },
    joinRoom: () => {
      const v = (root.querySelector('[name="roomcode"]')?.value || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{4,8}$/.test(v)) { toast(T(['رمز الغرفة من 4 إلى 8 حروف أو أرقام', 'The room code is 4 to 8 letters or digits']), 'bad'); return; }
      location.hash = '#/wallet?room=' + v;
    },
    tab: a => go(a.dataset.to),
    newRequest: () => { U.retry = null; go('request'); },
    resend: a => {
      const r = W.requests.find(x => x.id === a.dataset.id);
      if (!r || !r.payload) return;
      r.status = 'pending'; save(); render();
      bus.send('request', r.payload, 'company');
      resendUntilAck(r);
    },
    retry: a => {
      const r = W.requests.find(x => x.id === a.dataset.id);
      U.retry = r?.reason || null;
      if (r) Object.assign(U.form, { role: r.role, branch: r.branch, purpose: r.purpose });
      U.ctx = null; go('consent');
    },
    toConsent: () => {
      U.form.role = val(root, 'role'); U.form.branch = val(root, 'branch'); U.form.purpose = val(root, 'purpose');
      U.ctx = null; go('consent');
    },
    reviewInvite: a => { U.ctx = { invite: W.invites.find(i => i.id === a.dataset.id) }; go('consent'); },
    declineInvite: a => { const i = W.invites.find(x => x.id === a.dataset.id); if (i) i.status = 'declined'; save(); render(); },
    send,
    openPass: a => go('pass', { sel: a.dataset.id }),
    showQR: openQR,
    closeQR,
    tap: async () => {
      if (!U.qr) return;
      await refreshQR(); // كل لمسة = توقيع جديد، مثل NFC
      bus.send('tap', { qr: U.qr.code });
      emit('tap', {});
      const b = root.querySelector('[data-a="tap"]');
      if (b) { b.classList.add('pulse'); setTimeout(() => b.classList.remove('pulse'), 900); }
      vibrate(25);
    },
    withdraw: a => withdraw(a.dataset.id),
    lang: () => setLang(lang() === 'ar' ? 'en' : 'ar'),
    mute: () => { setMuted(!isMuted()); render(); },
    lens: () => setLens(!lensOn()),
    wipe: async () => {
      if (!confirm(T(['متأكد؟ بتنحذف المحفظة وكل التصاريح من هذا الجوال.', 'Delete the wallet and all passes from this phone?']))) return;
      await db.del(ns + ':state');
      bus && bus.close(); bus = null; W = null;
      Object.assign(U, { screen: 'intro', intro: 0, qr: null, ctx: null });
      render();
    }
  };
  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (!a || !root.contains(a)) return;
    const fn = actions[a.dataset.a];
    if (fn) { e.preventDefault(); fn(a, e); }
  });
  root.addEventListener('input', e => { if (e.target.name === 'fullName' && U.nf) U.nf.name = e.target.value; });
  root.addEventListener('change', e => {
    if (e.target.name === 'nm') U.form.shareFull = e.target.value === 'full';
  });
  const offLang = onLang(() => render());
  const offLens = onLensChange(() => render());
  const tick = setInterval(() => { if (U.screen === 'home' && !U.busy) refresh(); }, 60000);

  render();

  /* ---------- واجهة برمجية للجولة التلقائية ---------- */
  return {
    get code() { return W?.code; },
    get state() { return { screen: U.screen, W, U }; },
    async autoOnboard() {
      if (W) return;
      U.intro = 2; render(); await sleep(700);
      await startNafath(); U.nf.name = PERSON.fullName[0]; render(); await sleep(1100);
      const b = root.querySelector(`[data-n="${U.nf.code}"]`); b?.classList.add('press'); await sleep(500);
      await pickNafath(U.nf.code);
    },
    async autoRequest(opts = {}) {
      Object.assign(U.form, { role: 'contractor', branch: 'RUH', purpose: 'maint', shareFull: true }, opts);
      go('request'); await sleep(1500);
      U.ctx = null; go('consent'); await sleep(2600);
      await send();
    },
    async autoAcceptInvite() {
      const i = W.invites.find(x => x.status === 'new');
      if (!i) return false;
      U.ctx = { invite: i }; go('consent'); await sleep(2200);
      await send();
      return true;
    },
    async autoShowQR() { if (U.screen !== 'pass') { const p = W.passes.find(x => passState(x) === 'active'); if (!p) return; go('pass', { sel: p.c.jti }); await sleep(900); } await openQR(); },
    autoTap: () => actions.tap(),
    closeQR,
    goHome: () => { closeQR(); go('home'); },
    destroy() {
      clearInterval(qrTimer); clearInterval(clockTimer); clearInterval(tick); clearInterval(syncTimer);
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('visibilitychange', onVisible);
      offLang(); offLens(); cleanupTilt(); bus && bus.close();
    },
    async wipe() { await db.del(ns + ':state'); bus && bus.close(); bus = null; W = null; Object.assign(U, { screen: 'intro', intro: 0, qr: null, ctx: null, busy: false }); render(); }
  };
}
