// محرك الشركة (بدون واجهة)
// ----------------------------------------------------------------------------
// هذا "العقل" في النظام. الواجهة (portal.js) تقرأ الحالة وتنادي الدوال، والأجهزة الثانية
// تكلمه برسائل عبر الناقل. كل قرار يغيّر حالة يصير هنا، وفي مكان واحد:
//
//   • الطلبات والدعوات وإصدار التصاريح وقائمة الإلغاء
//   • الموظفين والصلاحيات وسجل التدقيق
//   • تسجيل أجهزة البوابة (الإقران بسر لمرة وحدة)
//   • قرار الدخول المركزي: تفويض مؤقت عند المسح، ثم تأكيد العبور من الحارس
//
// ملاحظة عن الذرّية (atomicity):
//   JavaScript ينفّذ كل دالة لين أول await بدون مقاطعة. فكل "فحص ثم تغيير" مكتوب
//   في قسم واحد بدون await في وسطه، ومعلَّم بتعليق "قسم ذرّي". هذا يضمن إن بوابتين
//   ترسلان نفس الرمز في نفس اللحظة: وحدة بس تنجح.
// ----------------------------------------------------------------------------
import { genKey, pubJwk, randomCode, randomB64, nowSec, jwsVerify, importPubJwk, parseDidJwk, sha256b64, thumbprint, b64u } from '../core/crypto.js';
import { verifyRequest, issuePass, holderKeyB64, newBits, setBit, signStatus, verifyAtGate, parseQR, GATE_CHECKS, STATUS_SIZE } from '../core/creds.js';
import { genBoxKey, boxPubJwk, seal, unseal, mac, macOk } from '../core/seal.js';
import { TYP, signMsg, openMsg, peek, signTrust } from '../core/proto.js';
import { checkPass, PRESENCE, AUTH_TTL_MS, UNDO_MS } from '../core/access.js';
import { COMPANY_ID } from '../core/issuers.js';
import * as db from '../state/db.js';

/* ---------- الإعدادات ---------- */
const STATE_VERSION = 3;                 // يتغير لما يتغير شكل الحالة المحفوظة
export const RETENTION_DAYS = 30;        // الأسماء تنحذف بعدها
export const PAIR_TTL_MS = 10 * 60e3;    // صلاحية رمز تسجيل البوابة
const USED_TTL_MS = 3 * 60e3;            // نتذكر التواقيع المستخدمة 3 دقائق (الرمز يعيش 30 ثانية ±30)
const IDEM_MAX = 300;                    // عدد الردود المحفوظة لإعادة الإرسال الآمن

/* ---------- الأدوار والصلاحيات ---------- */
export const ROLES = {
  admin: { name: ['مدير النظام', 'Administrator'], perms: ['invite', 'approve', 'revoke', 'log', 'users', 'gates'] },
  supervisor: { name: ['مشرف فرع', 'Branch supervisor'], perms: ['invite', 'approve', 'log'] },
  host: { name: ['مضيف', 'Host'], perms: ['invite'] },
  security: { name: ['أمن', 'Security'], perms: ['revoke', 'log', 'gates'] },
  management: { name: ['إدارة', 'Management'], perms: ['log'] }
};
export const PERM_NAMES = {
  invite: ['دعوة زوار', 'Invite visitors'], approve: ['قبول الطلبات', 'Approve requests'],
  revoke: ['إلغاء وتعليق التصاريح', 'Revoke and suspend passes'], log: ['عرض السجل', 'View log'],
  users: ['إدارة الصلاحيات', 'Manage access'], gates: ['تسجيل البوابات', 'Register gates']
};
const ALL_B = ['RUH', 'JED', 'DMM'], ALL_Z = ['Z7', 'ZS', 'ZL'];
const DEFAULT_EMPLOYEES = [
  { id: 'e1', name: ['سارة القحطاني', 'Sara Alqahtani'], role: 'admin', branches: ALL_B, zones: ALL_Z, active: true },
  { id: 'e2', name: ['فهد الدوسري', 'Fahad Aldossary'], role: 'host', branches: ['RUH'], zones: ['Z7', 'ZL'], active: true },
  { id: 'e3', name: ['نورة الشهري', 'Noura Alshehri'], role: 'supervisor', branches: ['RUH', 'JED'], zones: ALL_Z, active: true },
  { id: 'e4', name: ['ماجد الحربي', 'Majed Alharbi'], role: 'security', branches: ALL_B, zones: ALL_Z, active: true },
  { id: 'e5', name: ['ريم العتيبي', 'Reem Alotaibi'], role: 'management', branches: ALL_B, zones: ALL_Z, active: true }
];

async function freshState() {
  const k = await genKey(false);      // مفتاح التوقيع (ختم التصاريح وحزمة الثقة)
  const b = await genBoxKey();        // مفتاح الصندوق (فتح الطلبات المشفّرة) منفصل عن مفتاح التوقيع
  return {
    v: STATE_VERSION,
    key: { priv: k.privateKey, pub: k.publicKey, jwk: await pubJwk(k.publicKey) },
    box: { priv: b.privateKey, pub: b.publicKey, jwk: await boxPubJwk(b.publicKey) },
    bits: newBits(), ver: 1, nextIdx: 1 + Math.floor(Math.random() * 50),
    nonces: {}, requests: [], invites: [], passes: [], log: [], audit: [],
    gates: [], pairings: {}, auths: {}, used: [], idem: [],
    employees: JSON.parse(JSON.stringify(DEFAULT_EMPLOYEES)), actor: 'e1', // structuredClone يحتاج Safari 15.4
    policy: { full: true, emp: true, escort: true }, skewDays: 0, trustJws: null
  };
}

/**
 * ينشئ محرك الشركة ويربطه بالناقل.
 * @param {{bus: object, ns?: string}} opts  ns = بادئة مفاتيح التخزين (للجولة والاختبارات)
 */
export async function createCompany({ bus, ns = 'company' }) {
  let S = await db.get(ns + ':state');
  if (!S || S.v !== STATE_VERSION) { S = await freshState(); await db.set(ns + ':state', S); }
  const subs = new Set();
  let saveT = null;
  const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { S.used = [...usedAt].slice(-500); db.set(ns + ':state', S); }, 60); };
  const emit = (type, data) => subs.forEach(f => f(type, data));
  const changed = () => { save(); emit('change'); };
  const now = () => nowSec() + S.skewDays * 86400; // ساعة الاحتفاظ بالبيانات (تقبل "تقديم الزمن" للعرض)
  let tp = await thumbprint(S.key.jwk);

  // ذاكرة التواقيع المستخدمة على مستوى الشركة كلها (كل البوابات)
  const usedAt = new Map(S.used || []);
  const usedSet = new Set(usedAt.keys());
  const pruneUsed = () => {
    const floor = Date.now() - USED_TTL_MS;
    for (const [k, t] of usedAt) if (t < floor) { usedAt.delete(k); usedSet.delete(k); }
  };
  const markUsed = () => { for (const k of usedSet) if (!usedAt.has(k)) usedAt.set(k, Date.now()); };

  /* ---------- الصلاحيات ---------- */
  const actor = () => S.employees.find(e => e.id === S.actor) || S.employees[0];
  /** هل الموظف الحالي يملك الصلاحية ضمن الفرع والمكان؟ */
  function can(perm, scope = {}, who = actor()) {
    if (!who || !who.active || !ROLES[who.role].perms.includes(perm)) return false;
    if (scope.branch && !who.branches.includes(scope.branch)) return false;
    if (scope.zone && !who.zones.includes(scope.zone)) return false;
    return true;
  }
  function audit(action, detail) {
    S.audit.unshift({ t: Date.now(), by: actor().id, action, detail });
    S.audit = S.audit.slice(0, 200);
  }
  function deny(perm, scope) {
    audit('denied', { perm, ...scope });
    changed();
    return { ok: false, error: 'forbidden' };
  }
  /** سجل البوابات: كل محاولة وكل دخول وخروج وتصحيح. ما فيه أسماء، فقط رقم التصريح. */
  function logEvent(ev) {
    S.log.unshift({ id: randomB64(8), t: Date.now(), ...ev });
    S.log = S.log.slice(0, 400);
  }
  const gateById = id => S.gates.find(g => g.id === id);
  const passById = id => S.passes.find(p => p.jti === id);

  /* ---------- حزمة الثقة وقائمة الإلغاء ---------- */
  /** حزمة الثقة الموقّعة: مفتاح الشركة، مفتاح الصندوق، وقائمة الإلغاء الحالية. */
  async function trust() {
    if (!S.trustJws) {
      const status = await signStatus(S.key.priv, { iss: COMPANY_ID, bits: S.bits, ver: S.ver, iat: nowSec() });
      S.trustJws = await signTrust(S.key.priv, { iss: COMPANY_ID, jwk: S.key.jwk, box: S.box.jwk, status, iat: nowSec() });
    }
    return S.trustJws;
  }
  const publishTrust = async () => bus.send('trust', { jws: await trust() });
  /**
   * رسالة للمحفظة: موقّعة بمفتاح الشركة ومربوطة برمز المحفظة ونوع الرسالة.
   * أي أحد في الغرفة يقدر يرسل للمُرحّل، فالمحفظة ما تصدّق إلا اللي يحمل هذا التوقيع.
   */
  const toWallet = async (type, data, wallet) =>
    bus.send(type, { jws: await signMsg(S.key.priv, TYP.wallet, { t: type, w: wallet, d: data, iat: nowSec() }) }, wallet);

  /* ---------- الـ nonces (رموز التحقق لمرة وحدة) ---------- */
  function issueNonce(wallet, extra = {}) {
    const nonce = randomB64(12);
    const t = now();
    for (const [n, v] of Object.entries(S.nonces)) if (v.exp < t) delete S.nonces[n];
    S.nonces[nonce] = { wallet, exp: t + 600, ...extra };
    save();
    return { nonce, aud: COMPANY_ID, exp: t + 600 };
  }
  function consumeNonce(nonce) {
    const n = S.nonces[nonce];
    if (!n || n.used || n.exp < now()) return false;
    n.used = true; // قسم ذرّي: الفحص والتعليم بدون await بينهم
    return n;
  }

  /* ---------- التصاريح ---------- */
  async function mintPass({ holderJwk, wallet, requestId, name, firstOnly, vtype, branch, zone, durH, sched, weeks, host, entry = 'multi' }) {
    const t = now();
    const escort = zone === 'ZS' && S.policy.escort ? 1 : undefined;
    const idx = S.nextIdx++ % STATUS_SIZE;
    const exp = sched ? t + (weeks || 4) * 7 * 86400 : t + Math.round(durH * 3600);
    const claims = {
      iss: COMPANY_ID, jti: randomCode(6), iat: t, nbf: t - 300, exp, t: vtype === 'contractor' ? 'c' : 'v',
      b: branch, z: zone, ...(escort ? { e: 1 } : {}), ...(sched ? { sc: sched } : {}), s: idx, k: await holderKeyB64(holderJwk)
    };
    const jws = await issuePass(S.key.priv, claims);
    S.passes.unshift({
      jti: claims.jti, wallet, requestId, name: name || null, firstOnly, nameExp: t + RETENTION_DAYS * 86400,
      vtype, branch, zone, nbf: claims.nbf, exp: claims.exp, s: idx, revoked: false, suspended: false, escort: !!escort,
      sched: sched || null, entry, entries: 0, presence: PRESENCE.outside,
      issuedBy: actor().id, host: host || actor().id, at: Date.now(), jws
    });
    return { jws, claims };
  }

  /** إلغاء أو إعادة تفعيل تصريح. القائمة الجديدة توصل البوابات والمحفظة. */
  async function revoke(jti, on = true) {
    const p = passById(jti);
    if (!p) return { ok: false };
    if (!can('revoke')) return deny('revoke', { jti });
    p.revoked = on;
    setBit(S.bits, p.s, on ? 1 : 0);
    S.ver++;
    S.trustJws = null;
    audit(on ? 'revoke' : 'unrevoke', { jti });
    if (on && p.presence === PRESENCE.inside) emit('notify', { kind: 'bad', msg: ['انلغى تصريح {n} وهو داخل المبنى', '{n}’s pass was revoked while inside'], vars: { n: p.name || jti } });
    changed();
    await publishTrust();
    toWallet('pass-status', { jti, revoked: on, suspended: p.suspended }, p.wallet);
    return { ok: true };
  }

  /** فك تعليق تصريح (بعد مراجعة عدم تطابق الهوية). */
  function unsuspend(jti) {
    const p = passById(jti);
    if (!p) return { ok: false };
    if (!can('revoke')) return deny('revoke', { jti });
    p.suspended = false;
    audit('unsuspend', { jti });
    changed();
    toWallet('pass-status', { jti, revoked: p.revoked, suspended: false }, p.wallet);
    return { ok: true };
  }

  /* ---------- الطلبات ---------- */
  function policyFails(r) {
    const f = [];
    if (!r.verify.ok) f.push(['فشل التحقق من هوية الزائر', 'Visitor identity could not be verified']);
    if (S.policy.full && r.firstOnly) f.push(['الشركة تشترط الاسم الكامل، والزائر شارك الاسم الأول فقط', 'Full name is required; only the first name was shared']);
    if (S.policy.emp && r.role === 'contractor') {
      const e = r.employment || {};
      if (e.missing) f.push(['ما فيه إثبات عمل', 'No proof of employment']);
      else if (e.expired) f.push(['إثبات العمل منتهي', 'Proof of employment has expired']);
      else if (!e.ok) f.push(['إثبات العمل غير صالح', 'Proof of employment is invalid']);
    }
    return f;
  }

  /** الطلب يوصل داخل ظرف مشفّر لصندوق الشركة، فالمُرحّل ما يشوف الاسم. */
  async function handleRequest(d) {
    let inner;
    try { inner = await unseal(S.box.priv, S.box.pub, d.sealed, 'request'); } catch (e) { return; }
    const { jws, wallet } = inner || {};
    if (!jws || !wallet) return;
    const v = await verifyRequest(jws, { aud: COMPANY_ID, consumeNonce, now: now() });
    const r = v.req || {};
    const dup = S.requests.find(x => x.id === r.id);
    if (dup) { if (dup.wallet === wallet) resendStatus(dup); return; } // مكرر: المحفظة ما وصلها ردنا، نعيده
    const rec = {
      id: r.id || 'REQ-' + randomCode(5), wallet, kind: r.kind, invite: r.invite, role: r.role, branch: r.branch, purpose: r.purpose,
      name: v.name, firstOnly: v.firstOnly, nameExp: now() + RETENTION_DAYS * 86400, disclosed: v.disclosed,
      verify: { ok: v.ok, checks: v.checks }, employment: v.employment, holder: r.holder, status: 'new', at: Date.now(), jws
    };
    S.requests.unshift(rec);
    if (r.kind === 'invite') {
      // الدعوة مربوطة بمحفظة محددة: نفس رمز المحفظة اللي حدده المضيف، ولمرة وحدة
      const inv = S.invites.find(i => i.id === r.invite);
      const fails = policyFails(rec);
      if (inv && inv.status === 'sent' && inv.wallet === wallet && !fails.length) {
        inv.status = 'accepted';
        rec.status = 'approved';
        const dd = inv.details;
        const { jws: pass, claims } = await mintPass({
          holderJwk: v.holderJwk, wallet, requestId: rec.id, name: v.name, firstOnly: v.firstOnly, vtype: dd.vtype, branch: dd.branch,
          zone: dd.zone, durH: dd.durH, sched: dd.sched, weeks: dd.weeks, host: inv.host, entry: dd.entry || 'multi'
        });
        rec.passId = claims.jti;
        toWallet('decision', { requestId: rec.id, status: 'approved', pass, invite: inv.id }, wallet);
        emit('notify', { kind: 'ok', msg: ['{n} قبل الدعوة وصدر تصريحه', '{n} accepted the invite; pass issued'], vars: { n: v.name } });
      } else {
        rec.status = 'rejected';
        rec.reason = fails[0] || ['الدعوة غير صالحة', 'Invalid invite'];
        toWallet('decision', { requestId: rec.id, status: 'rejected', reason: rec.reason }, wallet);
      }
    } else {
      emit('notify', { kind: 'info', msg: ['طلب زيارة جديد من {n}', 'New visit request from {n}'], vars: { n: v.name || '—' } });
      toWallet('request-ack', { requestId: rec.id }, wallet);
    }
    changed();
  }

  /**
   * يعيد للمحفظة حالة طلبها الحالية: القرار لو انقرر، أو تأكيد إنه وصل وينتظر.
   * يُستخدم لما تعيد المحفظة إرسال طلب، أو تسأل عن طلباتها بعد ما رجعت (sync).
   */
  function resendStatus(rec) {
    if (rec.status === 'approved') {
      const p = S.passes.find(x => x.requestId === rec.id);
      if (p) toWallet('decision', { requestId: rec.id, status: 'approved', pass: p.jws, invite: rec.invite }, rec.wallet);
    } else if (rec.status === 'rejected' || rec.status === 'returned') {
      toWallet('decision', { requestId: rec.id, status: rec.status, reason: rec.reason }, rec.wallet);
    } else toWallet('request-ack', { requestId: rec.id }, rec.wallet);
  }

  /**
   * المحفظة رجعت (الجوال كان مقفل، أو الشبكة قطعت) وتسأل: وش صار على طلباتي وتصاريحي؟
   * نرد فقط بما يخص نفس رمز المحفظة، وكل رد موقّع، فلو أحد سأل باسمها ما يستفيد شي.
   */
  function onSync(d) {
    const wallet = d?.wallet;
    if (typeof wallet !== 'string') return;
    for (const id of (Array.isArray(d.ids) ? d.ids : []).slice(0, 20)) {
      const rec = S.requests.find(r => r.id === id && r.wallet === wallet);
      if (rec) resendStatus(rec);
    }
    for (const jti of (Array.isArray(d.jtis) ? d.jtis : []).slice(0, 20)) {
      const p = passById(jti);
      if (p && p.wallet === wallet) toWallet('pass-status', { jti, revoked: p.revoked, suspended: p.suspended }, wallet);
    }
  }

  async function approve(id, { zone, durH, sched, weeks }) {
    const rec = S.requests.find(r => r.id === id);
    if (!rec || rec.status !== 'new') return { ok: false, error: 'state' };
    if (!can('approve', { branch: rec.branch, zone })) return deny('approve', { branch: rec.branch, zone });
    if (policyFails(rec).length) return { ok: false, error: 'policy' };
    let holderJwk;
    try { holderJwk = parseDidJwk(rec.holder); } catch (e) { return { ok: false }; }
    rec.status = 'approving'; // يمنع قبول نفس الطلب مرتين لو انضغط الزر بسرعة
    let minted;
    try {
      minted = await mintPass({
        holderJwk, wallet: rec.wallet, requestId: rec.id, name: rec.name, firstOnly: rec.firstOnly,
        vtype: rec.role, branch: rec.branch, zone, durH, sched, weeks
      });
    } catch (e) { rec.status = 'new'; return { ok: false }; }
    const { jws, claims } = minted;
    rec.status = 'approved';
    rec.passId = claims.jti;
    rec.by = actor().id;
    audit('approve', { id, jti: claims.jti });
    changed();
    toWallet('decision', { requestId: id, status: 'approved', pass: jws }, rec.wallet);
    return { ok: true, jti: claims.jti };
  }
  function decide(id, status, reason) {
    const rec = S.requests.find(r => r.id === id);
    if (!rec || rec.status !== 'new') return { ok: false, error: 'state' };
    if (!can('approve', { branch: rec.branch })) return deny('approve', { branch: rec.branch });
    rec.status = status;
    rec.reason = reason;
    rec.by = actor().id;
    audit(status, { id });
    changed();
    toWallet('decision', { requestId: id, status, reason }, rec.wallet);
    return { ok: true };
  }

  /* ---------- الدعوات ---------- */
  function invite({ wallet, vtype, branch, zone, purpose, durH, sched, weeks, entry }) {
    if (!can('invite', { branch, zone })) return deny('invite', { branch, zone });
    const id = 'INV-' + randomCode(5);
    const ch = issueNonce(wallet, { invite: id });
    const details = { vtype, branch, zone, purpose, durH, sched: sched || null, weeks, entry: entry || 'multi' };
    S.invites.unshift({ id, wallet, host: actor().id, details, status: 'sent', at: Date.now() });
    audit('invite', { id, wallet, branch, zone });
    changed();
    toWallet('invite', { id, ...ch, host: actor().name, details }, wallet);
    return { ok: true, id };
  }

  /* ---------- تسجيل البوابات ---------- */
  /**
   * الأدمن ينشئ رمز تسجيل لمرة وحدة لبوابة في فرع محدد. السر يظهر في QR على شاشته فقط،
   * وما يمر في المُرحّل أبدًا. البوابة تثبت إنها تعرفه بـ HMAC.
   */
  /** @param {{branch: string, name?: string, quiet?: boolean}} o  quiet: تسجيل تلقائي (الجولة، التجربة، زر المقدّم) بدون تنبيه */
  async function createPairing({ branch, name, quiet = false }) {
    if (!can('gates', { branch })) return deny('gates', { branch });
    const secret = randomB64(16);
    const pid = (await sha256b64(secret)).slice(0, 16);
    for (const [k, v] of Object.entries(S.pairings)) if (v.exp < Date.now() || v.used) delete S.pairings[k];
    S.pairings[pid] = { secret, branch, name: name || null, exp: Date.now() + PAIR_TTL_MS, used: false, by: actor().id, quiet };
    audit('pair-create', { branch });
    changed();
    return { ok: true, pid, secret, branch, exp: S.pairings[pid].exp };
  }

  async function onGatePair(d, m) {
    const pr = S.pairings[d?.pid];
    const fail = reason => bus.send('gate-pair-fail', { pid: d?.pid, reason }, m.from);
    if (!pr) return fail('unknown');
    if (pr.used) return fail('used');
    if (pr.exp < Date.now()) return fail('expired');
    if (!d.gate?.jwk || !d.gate?.box || !(await macOk(pr.secret, { pid: d.pid, gate: d.gate }, d.mac))) return fail('mac');
    const gtp = await thumbprint(d.gate.jwk);
    // قسم ذرّي: الرمز يُستهلك مرة وحدة حتى لو وصل طلبين بنفس اللحظة
    if (pr.used) return fail('used');
    pr.used = true;
    const n = S.gates.filter(g => g.branch === pr.branch).length + 1;
    const gate = { id: 'G-' + randomCode(4), branch: pr.branch, name: pr.name || null, n, jwk: d.gate.jwk, box: d.gate.box, tp: gtp, pairedAt: Date.now(), pairedBy: pr.by, active: true };
    S.gates.push(gate);
    audit('pair', { gid: gate.id, branch: gate.branch });
    changed();
    const reply = { pid: d.pid, gid: gate.id, branch: gate.branch, n, trust: await trust() };
    bus.send('gate-paired', { ...reply, mac: await mac(pr.secret, reply) }, m.from);
    if (!pr.quiet) emit('notify', { kind: 'ok', msg: ['تسجّلت بوابة جديدة في {b}', 'A new gate was registered at {b}'], vars: { b: gate.branch } });
  }

  function setGateActive(gid, active) {
    const g = gateById(gid);
    if (!g) return { ok: false };
    if (!can('gates', { branch: g.branch })) return deny('gates', { branch: g.branch });
    g.active = active;
    audit(active ? 'gate-on' : 'gate-off', { gid });
    changed();
    return { ok: true };
  }

  /** يفتح رسالة موقّعة من بوابة مسجّلة. البوابة الموقوفة تُقبل رسائلها للسجل فقط. */
  async function fromGate(jws, typ, skew) {
    const g = gateById(peek(jws).gid);
    if (!g) return null;
    const r = await openMsg(g.jwk, jws, typ, nowSec(), skew);
    return r && r.gid === g.id ? { g, r } : null;
  }

  /* ---------- الرد الآمن عند إعادة الإرسال ---------- */
  // لو البوابة أعادت نفس الطلب (انقطع الاتصال قبل الرد)، نرجّع نفس الرد بالضبط بدل ما ننفّذ مرتين.
  const idemGet = k => S.idem.find(x => x.k === k);
  const idemPut = (k, type, data) => { S.idem.unshift({ k, type, data }); S.idem = S.idem.slice(0, IDEM_MAX); };

  /* ---------- قرار الدخول المركزي ---------- */
  /**
   * البوابة مسحت رمزًا وفحوصها المحلية نجحت. الشركة تعيد الفحص كاملًا بمفتاحها،
   * وتفحص التكرار على مستوى كل البوابات، ثم تصدر تفويضًا مؤقتًا (120 ثانية).
   * التفويض ما يغيّر حالة الزائر. الحالة تتغير فقط لما الحارس يأكد العبور (settle).
   */
  async function onAuthzReq(d, m) {
    const x = await fromGate(d?.jws, TYP.authzReq);
    if (!x) return;
    const { g, r } = x;
    const cached = idemGet('a:' + r.rid);
    if (cached) return bus.send(cached.type, cached.data, m.from);
    const mode = r.mode === 'out' ? 'out' : 'in';
    const nowMs = Date.now();
    pruneUsed();
    const v = await verifyAtGate(r.qr, { companyPub: S.key.pub, status: { bits: S.bits }, branch: g.branch, nowMs, seen: usedSet });
    // ===== قسم ذرّي: من هنا لين تسجيل القرار ما فيه await =====
    markUsed();
    const need = mode === 'in' ? GATE_CHECKS : ['format', 'seal', 'holder', 'fresh', 'replay', 'branch'];
    const local = need.find(k => !v.res[k]) || null;
    const p = v.claims ? passById(v.claims.jti) : null;
    const reason = local || checkPass(p, { gate: g, mode, nowMs });
    let auth = null;
    if (!reason) {
      for (const a of Object.values(S.auths)) if (a.jti === p.jti && a.state === 'pending') a.state = 'superseded';
      auth = { aid: 'A-' + randomCode(6), jti: p.jti, gid: g.id, mode, exp: nowMs + AUTH_TTL_MS, state: 'pending', at: nowMs };
      S.auths[auth.aid] = auth;
    }
    logEvent({ kind: reason ? 'deny' : 'authz', jti: v.claims?.jti || null, gid: g.id, branch: g.branch, mode, reason, ms: +v.ms.toFixed(1) });
    pruneAuths();
    // ===== نهاية القسم الذرّي =====
    const host = p ? S.employees.find(e => e.id === p.host) : null;
    const body = {
      gid: g.id, rid: r.rid, ok: !reason, reason, mode, iat: nowSec(),
      ...(auth ? { aid: auth.aid, exp: auth.exp, jti: p.jti, name: p.name, firstOnly: !!p.firstOnly, host: host?.name || null, zone: p.zone, escort: !!p.escort, vtype: p.vtype } : {})
    };
    // القرار موقّع من الشركة، ثم مقفول لصندوق البوابة: الاسم ما يظهر لأحد غير الحارس
    const sealed = await seal(g.box, await signMsg(S.key.priv, TYP.authz, body), 'authz');
    const data = { gid: g.id, rid: r.rid, sealed };
    idemPut('a:' + r.rid, 'authz', data);
    changed();
    bus.send('authz', data, m.from);
  }

  /**
   * الحارس ضغط: "دخل" (admit)، أو "الهوية ما تطابق" (mismatch)، أو "ما دخل" (cancel).
   * عند "دخل" نعيد فحص كل شروط الدخول، لأن ممكن شي تغيّر بعد المسح (إلغاء، تعليق، وقت).
   */
  async function onSettle(d, m) {
    const x = await fromGate(d?.jws, TYP.settle);
    if (!x) return;
    const { g, r } = x;
    const cached = idemGet('s:' + r.idem);
    if (cached) return bus.send(cached.type, cached.data, m.from);
    const nowMs = Date.now();
    let res;
    // ===== قسم ذرّي =====
    const a = S.auths[r.aid];
    const p = a ? passById(a.jti) : null;
    if (!a || a.gid !== g.id || !p) res = { ok: false, reason: 'state' };
    else if (a.state !== 'pending') res = { ok: false, reason: 'state', state: a.state };
    else if (nowMs > a.exp) { a.state = 'expired'; res = { ok: false, reason: 'expired-auth' }; logEvent({ kind: 'expire', jti: a.jti, gid: g.id, branch: g.branch, mode: a.mode }); }
    else if (r.outcome === 'admit') {
      const why = checkPass(p, { gate: g, mode: a.mode, nowMs });
      if (why) { a.state = 'rejected'; res = { ok: false, reason: why }; logEvent({ kind: 'deny', jti: a.jti, gid: g.id, branch: g.branch, mode: a.mode, reason: why, atConfirm: true }); }
      else {
        a.state = 'admitted'; a.settledAt = nowMs;
        if (a.mode === 'in') { p.presence = PRESENCE.inside; p.entries = (p.entries || 0) + 1; p.lastIn = nowMs; }
        else { p.presence = PRESENCE.outside; p.lastOut = nowMs; }
        res = { ok: true, presence: p.presence };
        logEvent({ kind: a.mode === 'in' ? 'entry' : 'exit', jti: a.jti, gid: g.id, branch: g.branch, mode: a.mode, aid: a.aid });
      }
    } else if (r.outcome === 'mismatch') {
      a.state = 'rejected';
      p.suspended = true; p.suspendedAt = nowMs;
      res = { ok: true, suspended: true };
      logEvent({ kind: 'mismatch', jti: a.jti, gid: g.id, branch: g.branch, mode: a.mode });
    } else {
      a.state = 'cancelled';
      res = { ok: true, cancelled: true };
      logEvent({ kind: 'cancel', jti: a.jti, gid: g.id, branch: g.branch, mode: a.mode, reason: String(r.reason || '').slice(0, 40) || null });
    }
    // ===== نهاية القسم الذرّي =====
    if (res.ok && r.outcome === 'admit' && a.mode === 'in') emit('notify', { kind: 'ok', msg: ['دخل زائرك {n} في {b}', 'Your visitor {n} entered at {b}'], vars: { n: p.name || p.jti, b: g.branch }, host: p.host });
    if (res.suspended) {
      emit('notify', { kind: 'bad', msg: ['الحارس في {b}: هوية حامل التصريح {j} ما تطابق. التصريح معلّق.', 'Guard at {b}: the holder of {j} did not match. Pass suspended.'], vars: { j: p.jti, b: g.branch }, host: p.host });
      toWallet('pass-status', { jti: p.jti, revoked: p.revoked, suspended: true }, p.wallet);
    }
    const data = { gid: g.id, jws: await signMsg(S.key.priv, TYP.settled, { gid: g.id, aid: r.aid, idem: r.idem, ...res, iat: nowSec() }) };
    idemPut('s:' + r.idem, 'settled', data);
    changed();
    bus.send('settled', data, m.from);
  }

  /**
   * تصحيح تأكيد دخول خاطئ. نفرّق بين:
   *   crossed = 'no'      الحارس متأكد إن الشخص ما عبر  → يرجع "خارج"
   *   crossed = 'unknown' الحارس مو متأكد              → "غير مؤكد"، وما نفترض إنه طلع
   * السجل الأصلي ما ينحذف، ينضاف حدث تصحيح.
   */
  async function onUndo(d, m) {
    const x = await fromGate(d?.jws, TYP.undo);
    if (!x) return;
    const { g, r } = x;
    const cached = idemGet('u:' + r.idem);
    if (cached) return bus.send(cached.type, cached.data, m.from);
    const a = S.auths[r.aid];
    const p = a ? passById(a.jti) : null;
    let res;
    // ===== قسم ذرّي =====
    if (!a || !p || a.gid !== g.id || a.state !== 'admitted' || a.mode !== 'in') res = { ok: false, reason: 'state' };
    else if (Date.now() - a.settledAt > UNDO_MS) res = { ok: false, reason: 'late' };
    else {
      a.state = 'voided';
      if (r.crossed === 'no') { p.presence = PRESENCE.outside; p.entries = Math.max(0, (p.entries || 1) - 1); }
      else p.presence = PRESENCE.unknown;
      res = { ok: true, presence: p.presence };
      logEvent({ kind: 'void', jti: a.jti, gid: g.id, branch: g.branch, crossed: r.crossed === 'no' ? 'no' : 'unknown', aid: a.aid });
    }
    // ===== نهاية القسم الذرّي =====
    const data = { gid: g.id, jws: await signMsg(S.key.priv, TYP.settled, { gid: g.id, aid: r.aid, idem: r.idem, undo: true, ...res, iat: nowSec() }) };
    idemPut('u:' + r.idem, 'settled', data);
    changed();
    bus.send('settled', data, m.from);
  }

  /** محاولة رفضتها البوابة محليًا (تزوير، نسخ، صورة…): تنسجل بدون ما تغيّر شي. */
  async function onAttempt(d) {
    const x = await fromGate(d?.jws, TYP.attempt);
    if (!x) return;
    const { g, r } = x;
    if (S.log.some(l => l.ref === r.id)) return;
    logEvent({ kind: 'deny', ref: r.id, jti: r.jti || null, gid: g.id, branch: g.branch, mode: r.mode, reason: r.reason, ms: r.ms, local: true });
    changed();
  }

  /**
   * دخول سجّله الحارس يدويًا وقت انقطاع الاتصال. الدخول حصل فعلًا، فنسجّله،
   * لكن نفحصه بعدين ونعلّم أي تعارض (رمز مستخدم، تصريح ملغى…) للمراجعة.
   */
  async function onOffline(d, m) {
    const x = await fromGate(d?.jws, TYP.offline, 24 * 3600); // التسجيل اليدوي قد يوصل بعد ساعات
    if (!x) return;
    const { g, r } = x;
    // تأكيد موقّع: البوابة تحذف التسجيل من طابورها فقط لما يوصلها هذا (المكرر يتأكد بدون ما ينحسب مرتين)
    const ack = async () => bus.send('offline-ok', { jws: await signMsg(S.key.priv, TYP.offlineOk, { oid: r.oid, gid: g.id, iat: nowSec() }) }, m?.from);
    if (S.log.some(l => l.ref === r.oid)) return ack();
    let jti = null, kbSig = null;
    try { const q = parseQR(r.qr); jti = b64u.decJSON(q.passJws.split('.')[1]).jti; kbSig = q.kbJws.split('.')[2]; } catch (e) {}
    const p = jti ? passById(jti) : null;
    // ===== قسم ذرّي =====
    pruneUsed();
    let conflict = null;
    if (kbSig && usedSet.has(kbSig)) conflict = 'replay';
    else if (kbSig) { usedSet.add(kbSig); usedAt.set(kbSig, Date.now()); }
    if (!conflict) conflict = checkPass(p, { gate: g, mode: r.mode === 'out' ? 'out' : 'in', nowMs: r.at || Date.now() });
    if (r.outcome === 'admit' && p) {
      if (r.mode === 'out') p.presence = PRESENCE.outside;
      else { p.presence = PRESENCE.inside; p.entries = (p.entries || 0) + 1; }
    }
    logEvent({ kind: r.outcome === 'admit' ? (r.mode === 'out' ? 'exit' : 'entry') : 'cancel', ref: r.oid, jti, gid: g.id, branch: g.branch, mode: r.mode, offline: true, conflict });
    // ===== نهاية القسم الذرّي =====
    if (conflict) emit('notify', { kind: 'bad', msg: ['دخول يدوي وقت الانقطاع يحتاج مراجعة ({r})', 'A manual offline entry needs review ({r})'], vars: { r: conflict } });
    changed();
    ack();
  }

  function pruneAuths() {
    const floor = Date.now() - 24 * 3600e3;
    for (const [k, a] of Object.entries(S.auths)) if (a.at < floor) delete S.auths[k];
  }

  /* ---------- سحب الموافقة ---------- */
  async function onWithdraw({ requestId, jws }) {
    const rec = S.requests.find(r => r.id === requestId);
    if (!rec) return;
    try {
      const v = await jwsVerify(await importPubJwk(parseDidJwk(rec.holder)), jws);
      if (!v.ok || v.payload.rid !== requestId) return;
    } catch (e) { return; }
    rec.name = null; rec.purged = 'withdrawn';
    S.passes.filter(p => p.requestId === requestId).forEach(p => { p.name = null; p.purged = 'withdrawn'; });
    audit('withdraw', { id: requestId });
    changed();
    toWallet('withdraw-ok', { requestId }, rec.wallet);
  }

  /* ---------- الاحتفاظ بالبيانات ---------- */
  /** يحذف الأسماء اللي تجاوزت مدة الاحتفاظ. السجل يبقى برقم التصريح فقط. */
  function purge() {
    const t = now();
    let n = 0;
    for (const x of [...S.requests, ...S.passes]) if (x.name && x.nameExp < t) { x.name = null; x.purged = 'retention'; n++; }
    return n;
  }
  function timeTravel(days) {
    S.skewDays += days;
    const n = purge();
    audit('time', { days });
    changed();
    return n;
  }

  /* ---------- الموظفين ---------- */
  function upsertEmployee(e) {
    if (!can('users')) return deny('users', {});
    const i = S.employees.findIndex(x => x.id === e.id);
    if (i >= 0) {
      const before = S.employees[i];
      if (before.id === 'e1' && (e.role !== 'admin' || !e.active)) return { ok: false, error: 'last-admin' };
      S.employees[i] = { ...before, ...e };
      audit('user-update', { id: e.id, from: { role: before.role, branches: before.branches, zones: before.zones, active: before.active }, to: { role: e.role, branches: e.branches, zones: e.zones, active: e.active } });
    } else {
      const id = 'e' + (Math.max(...S.employees.map(x => +x.id.slice(1))) + 1);
      S.employees.push({ ...e, id, active: true });
      audit('user-add', { id, role: e.role });
    }
    changed();
    return { ok: true };
  }

  /* ---------- رسائل الناقل ---------- */
  const T_DEMO_GATE = 'بوابة العرض';
  bus.on('chal-req', (d, m) => { if (typeof d?.wallet === 'string') toWallet('chal', { ...issueNonce(d.wallet), ref: d.ref }, d.wallet); });
  bus.on('sync-req', d => onSync(d));
  bus.on('request', d => handleRequest(d));
  bus.on('trust-req', async (d, m) => bus.send('trust', { jws: await trust() }, m.from));
  bus.on('gate-pair', (d, m) => onGatePair(d, m));
  bus.on('authz-req', (d, m) => onAuthzReq(d, m));
  bus.on('settle', (d, m) => onSettle(d, m));
  bus.on('undo', (d, m) => onUndo(d, m));
  bus.on('attempt', d => onAttempt(d));
  bus.on('offline-entry', (d, m) => onOffline(d, m));
  bus.on('withdraw', d => onWithdraw(d));
  // وضع المقدّم يطلب رمز تسجيل لبوابة العرض بضغطة وحدة. يُقبل من نفس المتصفح فقط،
  // والرد محلي فقط، فالسر ما يمر على المُرحّل أبدًا. ينفّذ باسم مدير النظام وينسجل في التدقيق.
  bus.on('pair-ask', async (d, m) => {
    if (m.via !== 'local') return;
    const was = S.actor;
    S.actor = 'e1';
    const pending = createPairing({ branch: d?.branch || 'RUH', name: T_DEMO_GATE, quiet: true });
    S.actor = was; // createPairing يفحص الصلاحية قبل أول await
    const r = await pending;
    bus.send('pair-link', { ref: d?.ref, ok: !!r.ok, secret: r.ok ? r.secret : null, ck: tp }, m.from, { local: true });
  });
  /*
   * سيناريوهات العرض (أزرار "جرّب محاولات الغش"):
   * تُقبل فقط من وضع المقدّم على نفس المتصفح، أو من بوابة مسجّلة (موقّعة بمفتاحها).
   * الشركة تنفّذ اللي يخصها (إلغاء، فك إلغاء)، وبعدها تبثّ السيناريو موقّعًا بمفتاحها،
   * والبوابات والمحافظ ما تطبّق إلا السيناريو الموقّع من الشركة. كذا أحد في الجمهور ما يقدر يلعب فيها.
   */
  const SCENARIO_KINDS = new Set(['tamper', 'copy', 'replay', 'replay2', 'branch', 'time', 'offline', 'revoke', 'emp-expired', 'clear', 'unrevoke']);
  async function runScenario(kind) {
    if (!SCENARIO_KINDS.has(kind)) return false;
    const was = S.actor;
    S.actor = 'e1'; // باسم مدير النظام، ويُسجّل في التدقيق
    try {
      if (kind === 'revoke') { const p = S.passes.find(x => !x.revoked); if (p) await revoke(p.jti, true); }
      if (kind === 'unrevoke' || kind === 'clear') {
        for (const p of S.passes.filter(x => x.revoked)) await revoke(p.jti, false);
        for (const p of S.passes.filter(x => x.suspended)) unsuspend(p.jti);
      }
    } finally { S.actor = was; }
    bus.send('scenario', { jws: await signMsg(S.key.priv, TYP.scenario, { kind, iat: nowSec() }) });
    return true;
  }
  bus.on('scenario-req', async (d, m) => {
    let kind = null;
    if (m.via === 'local') kind = d?.kind;                          // وضع المقدّم على نفس المتصفح
    else if (d?.jws) { const x = await fromGate(d.jws, TYP.scenario); kind = x?.r.kind; } // بوابة مسجّلة
    const ok = kind ? await runScenario(kind) : false;
    if (m.via === 'local') bus.send('scenario-ok', { ref: d?.ref, ok }, m.from, { local: true });
  });

  purge();
  setTimeout(publishTrust, 300);

  return {
    get S() { return S; },
    /** بصمة مفتاح الشركة (RFC 7638). تُطبع في روابط الانضمام عشان الأجهزة تثبّتها. */
    get tp() { return tp; },
    on(fn) { subs.add(fn); return () => subs.delete(fn); },
    actor, can, setActor(id) { S.actor = id; changed(); },
    setPolicy(k, v) { S.policy[k] = v; audit('policy', { [k]: v }); changed(); },
    policyFails, approve, decide, invite, revoke, unsuspend, timeTravel, upsertEmployee, publishTrust, trust, now,
    createPairing, setGateActive,
    approveAllValid: async (zoneFor, durH) => {
      let n = 0;
      for (const r of S.requests.filter(x => x.status === 'new' && !policyFails(x).length && can('approve', { branch: x.branch, zone: zoneFor(x) }))) {
        if ((await approve(r.id, { zone: zoneFor(r), durH })).ok) n++;
      }
      return n;
    },
    nameOf: id => S.employees.find(e => e.id === id)?.name || ['—', '—'],
    async reset() { S = await freshState(); tp = await thumbprint(S.key.jwk); usedAt.clear(); usedSet.clear(); await db.set(ns + ':state', S); changed(); publishTrust(); }
  };
}
