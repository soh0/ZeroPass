// منطق جهاز البوابة (بدون واجهة)
// ----------------------------------------------------------------------------
// مفصول عن gate.js عشان يُختبر في Node بدون متصفح. مسؤول عن:
//   1. الإقران: البوابة تتسجل عند الشركة برمز لمرة وحدة من الأدمن (بدل الثقة بأول مفتاح يوصل).
//   2. الثقة: تحتفظ بمفتاح الشركة المثبّت، وتقبل تحديثات قائمة الإلغاء الموقّعة منه فقط.
//   3. الفحص المحلي: الختم، صاحب الجوال، الحداثة، التكرار على هذي البوابة، الفرع، الوقت.
//   4. السؤال المركزي: ترسل الرمز للشركة وتستلم قرارًا موقّعًا ومشفّرًا لها.
//   5. تأكيد الحارس: دخل / ما تطابق / ما دخل، وتصحيح التأكيد الخاطئ.
//   6. الانقطاع: لو الشركة ما ردّت، الحارس يقدر يسجّل يدويًا، والتسجيل ينرسل لما يرجع الاتصال.
//
// كل رسالة ترسلها البوابة موقّعة بمفتاحها المسجّل، وكل رسالة طلب لها معرّف فريد،
// فإعادة الإرسال بعد انقطاع آمنة: الشركة ترجّع نفس الرد بدل ما تنفّذ مرتين.
// ----------------------------------------------------------------------------
import { genKey, pubJwk, randomB64, nowSec, sha256b64 } from '../core/crypto.js';
import { verifyAtGate } from '../core/creds.js';
import { genBoxKey, boxPubJwk, unseal, mac, macOk } from '../core/seal.js';
import { TYP, signMsg, openMsg, verifyTrust, peek } from '../core/proto.js';
import * as db from '../state/db.js';

const STATE_VERSION = 3;
export const AUTHZ_TIMEOUT_MS = 2500;   // بعدها نعتبر الشركة غير متاحة ونعرض خيار التسجيل اليدوي
const PAIR_TIMEOUT_MS = 10000;
const SETTLE_TRIES = 3;

/**
 * @param {object} o
 * @param {object} o.bus        ناقل الرسائل (net/bus.js أو بديل للاختبار)
 * @param {string} [o.ns]       بادئة التخزين
 * @param {Function} [o.onChange] يُنادى لما تتغير الحالة (للواجهة)
 */
export async function createGateClient({ bus, ns = 'gate', onChange = () => {} }) {
  let G = await db.get(ns + ':state');
  if (!G || G.v !== STATE_VERSION) G = { v: STATE_VERSION, gid: null, branch: null, n: null, pin: null, trustJws: null, keys: null, seen: [], queue: [] };
  const seen = new Set(G.seen);
  let company = null;          // { pub, box, status, tp } من حزمة الثقة المثبّتة
  let simOffline = false;      // سيناريو العرض: البوابة "بدون اتصال"
  let pairingCk = null;        // بصمة الشركة المنتظرة أثناء الإقران
  const waiters = new Map();   // ردود ننتظرها: المفتاح rid أو idem أو pid
  const save = () => { G.seen = [...seen].slice(-400); return db.set(ns + ':state', G); };

  if (G.trustJws && G.pin) {
    const t = await verifyTrust(G.trustJws, G.pin);
    if (t.ok) company = t;
  }

  async function ensureKeys() {
    if (G.keys) return G.keys;
    const s = await genKey(false), b = await genBoxKey();
    G.keys = {
      sign: { priv: s.privateKey, pub: s.publicKey, jwk: await pubJwk(s.publicKey) },
      box: { priv: b.privateKey, pub: b.publicKey, jwk: await boxPubJwk(b.publicKey) }
    };
    await save();
    return G.keys;
  }
  const wait = (key, ms) => new Promise(res => {
    const t = setTimeout(() => { waiters.delete(key); res(null); }, ms);
    waiters.set(key, v => { clearTimeout(t); waiters.delete(key); res(v); });
  });
  const resolve = (key, v) => { const f = waiters.get(key); if (f) f(v); };
  const online = () => !simOffline && bus.status !== 'offline';

  /* ---------- الإقران ---------- */
  /**
   * يسجّل البوابة عند الشركة.
   * @param {string} secret  السر من رمز QR على شاشة الأدمن
   * @param {string} [ck]    بصمة مفتاح الشركة من نفس الرابط (طبقة تحقق إضافية)
   */
  async function pair(secret, ck) {
    // لو الرابط فيه بصمة الشركة: نتأكد من الشركة أول، قبل ما نكشف مفاتيح البوابة لأحد
    if (ck) {
      pairingCk = ck;
      const p0 = wait('ck', 4000);
      bus.send('trust-req', {}, 'company');
      const okCk = await p0;
      pairingCk = null;
      if (!okCk) return { ok: false, reason: 'trust-pin' };
    }
    const k = await ensureKeys();
    const pid = (await sha256b64(secret)).slice(0, 16);
    const gate = { jwk: k.sign.jwk, box: k.box.jwk };
    const p = wait('pair:' + pid, PAIR_TIMEOUT_MS);
    await bus.send('gate-pair', { pid, gate, mac: await mac(secret, { pid, gate }) }, 'company');
    const r = await p;
    if (!r) return { ok: false, reason: 'timeout' };
    if (r.fail) return { ok: false, reason: r.fail };
    const { mac: tag, ...reply } = r;
    if (!(await macOk(secret, reply, tag))) return { ok: false, reason: 'mac' };
    const t = await verifyTrust(reply.trust, ck || null);
    if (!t.ok) return { ok: false, reason: 'trust-' + t.reason };
    Object.assign(G, { gid: reply.gid, branch: reply.branch, n: reply.n, pin: t.tp, trustJws: reply.trust });
    company = t;
    seen.clear();
    await save();
    onChange('paired');
    return { ok: true, gid: G.gid, branch: G.branch };
  }

  async function forget() {
    Object.assign(G, { gid: null, branch: null, n: null, pin: null, trustJws: null, keys: null, queue: [] });
    company = null; seen.clear();
    await save();
    onChange('forgot');
  }

  /* ---------- الرسائل الواردة ---------- */
  bus.on('gate-paired', d => resolve('pair:' + d.pid, d));
  bus.on('gate-pair-fail', d => resolve('pair:' + d.pid, { fail: d.reason }));
  bus.on('trust', async d => {
    if (pairingCk && (await verifyTrust(d.jws, pairingCk)).ok) resolve('ck', true);
    if (!G.pin || simOffline) return;
    const t = await verifyTrust(d.jws, G.pin);         // مفتاح مختلف عن المثبّت = يُتجاهل
    if (!t.ok) return;
    if (company && t.status.ver < company.status.ver) return; // ما نرجع لقائمة أقدم
    company = t; G.trustJws = d.jws;
    save(); onChange('trust');
    flush();
  });
  bus.on('authz', async d => {
    if (d.gid !== G.gid || !company) return;
    try {
      const jws = await unseal(G.keys.box.priv, G.keys.box.pub, d.sealed, 'authz');
      const body = await openMsg(company.pub, jws, TYP.authz, nowSec());
      if (body && body.rid === d.rid && body.gid === G.gid) resolve('rid:' + d.rid, body);
    } catch (e) {}
  });
  bus.on('settled', async d => {
    if (d.gid !== G.gid || !company) return;
    const body = await openMsg(company.pub, d.jws, TYP.settled, nowSec());
    if (body && body.gid === G.gid) resolve('idem:' + body.idem, body);
  });
  // onStatus ينادي فورًا بالحالة الحالية: نأجل التنفيذ لين ينتهي إنشاء العميل
  bus.onStatus(s => setTimeout(() => { if (s === 'online') flush(); onChange('net'); }, 0));

  const sign = (typ, payload) => signMsg(G.keys.sign.priv, typ, { gid: G.gid, iat: nowSec(), ...payload });

  /* ---------- الفحص ---------- */
  /** الفحوص المحلية التسعة (creds.GATE_CHECKS) بمفتاح الشركة المثبّت. */
  function verifyLocal(qr, { nowMs = Date.now(), branch = G.branch } = {}) {
    return verifyAtGate(qr, { companyPub: company.pub, status: company.status, branch, nowMs, seen });
  }

  /**
   * يسأل الشركة. يرجّع القرار، أو { offline: true } لو ما فيه رد خلال المهلة.
   * يعيد إرسال نفس الطلب الموقّع مرة ثانية لو تأخر الرد (نفس rid، فالشركة ما تكرره).
   */
  async function authorize(qr, mode = 'in') {
    if (!online()) return { offline: true };
    const rid = randomB64(9);
    const jws = await sign(TYP.authzReq, { rid, mode, qr });
    const p = wait('rid:' + rid, AUTHZ_TIMEOUT_MS);
    bus.send('authz-req', { jws }, 'company');
    setTimeout(() => { if (waiters.has('rid:' + rid)) bus.send('authz-req', { jws }, 'company'); }, AUTHZ_TIMEOUT_MS / 2);
    const r = await p;
    return r || { offline: true };
  }

  /** تأكيد الحارس. outcome = 'admit' | 'mismatch' | 'cancel' */
  async function settle(aid, outcome, reason) {
    const idem = randomB64(9);
    const jws = await sign(TYP.settle, { aid, outcome, reason: reason || null, idem });
    for (let i = 0; i < SETTLE_TRIES; i++) {
      const p = wait('idem:' + idem, 2500);
      bus.send('settle', { jws }, 'company');
      const r = await p;
      if (r) return r;
    }
    return { ok: false, reason: 'no-reply' };
  }

  /** تصحيح تأكيد خاطئ. crossed = 'no' (متأكد ما عبر) | 'unknown' (مو متأكد). */
  async function undo(aid, crossed) {
    const idem = randomB64(9);
    const jws = await sign(TYP.undo, { aid, crossed, idem });
    for (let i = 0; i < SETTLE_TRIES; i++) {
      const p = wait('idem:' + idem, 2500);
      bus.send('undo', { jws }, 'company');
      const r = await p;
      if (r) return r;
    }
    return { ok: false, reason: 'no-reply' };
  }

  /** محاولة رفضتها البوابة محليًا: تنرسل للسجل فقط. */
  async function reportAttempt({ jti, reason, ms, mode }) {
    if (!G.gid) return;
    const jws = await sign(TYP.attempt, { id: randomB64(8), jti: jti || null, reason, ms, mode });
    if (online()) bus.send('attempt', { jws }, 'company');
  }

  /**
   * تسجيل يدوي وقت الانقطاع. ينحفظ في طابور، وينرسل أول ما يرجع الاتصال.
   * الشركة تقبل هذي الرسائل حتى بعد ساعات (توقيعها بوقت التسجيل).
   */
  async function offlineEntry({ qr, outcome, mode }) {
    const jws = await sign(TYP.offline, { oid: randomB64(9), qr, outcome, mode, at: Date.now() });
    G.queue.push(jws);
    await save();
    flush();
  }
  /** يرسل الطابور. التسجيل ينحذف منه فقط لما توصل تأكيدة موقّعة من الشركة (offline-ok). */
  function flush() {
    if (!online() || !G.queue.length || !company) return;
    for (const jws of G.queue) bus.send('offline-entry', { jws }, 'company');
  }
  bus.on('offline-ok', async d => {
    if (!company) return;
    const body = await openMsg(company.pub, d?.jws, TYP.offlineOk, nowSec());
    if (!body || body.gid !== G.gid) return;
    const before = G.queue.length;
    G.queue = G.queue.filter(j => peek(j).oid !== body.oid);
    if (G.queue.length !== before) { save(); onChange('flushed'); }
  });
  // الشركة ممكن تكون مسكّرة وقت الإرسال: نعيد المحاولة كل 10 ثوان لين يفضى الطابور
  const flushTimer = setInterval(flush, 10e3);
  flushTimer.unref?.(); // في Node (الاختبارات) ما يمنع العملية من الانتهاء

  /** الشركة طلبت سيناريو عرض موقّع: نتحقق من توقيعها قبل ما نطبّقه. */
  async function openScenario(jws) {
    if (!company) return null;
    return openMsg(company.pub, jws, TYP.scenario, nowSec());
  }
  /** زر سيناريو على هذي البوابة: طلب موقّع بمفتاحها، والشركة تنفّذ وتبثّ. */
  async function requestScenario(kind) {
    if (!G.gid || !G.keys) return;
    bus.send('scenario-req', { jws: await sign(TYP.scenario, { kind }) }, 'company');
  }

  return {
    get paired() { return !!(G.gid && company); },
    get gid() { return G.gid; },
    get branch() { return G.branch; },
    get n() { return G.n; },
    get status() { return company?.status || null; },
    get tp() { return G.pin; },
    get queued() { return G.queue.length; },
    get online() { return online(); },
    setSimOffline(v) { simOffline = v; if (!v) flush(); onChange('net'); },
    get simOffline() { return simOffline; },
    forgetSeen: sig => seen.delete(sig),
    pair, forget, verifyLocal, authorize, settle, undo, reportAttempt, offlineEntry, save, openScenario, requestScenario,
    close() { clearInterval(flushTimer); }
  };
}
