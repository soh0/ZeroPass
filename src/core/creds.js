// الـ credentials: هوية نفاذ وإثبات العمل (SD-JWT)، الطلب الموقّع، التصريح، قائمة الإلغاء، رمز البوابة
// ----------------------------------------------------------------------------
// دوال نقية (ما تلمس الشبكة ولا التخزين)، فتشتغل في المتصفح وفي Node وتُختبر لحالها.
// كل فحص يرجّع نتيجة لكل بند، عشان الواجهة تقدر تقول بالضبط وش اللي فشل.
// ----------------------------------------------------------------------------
import {
  b64u, jcs, sha256b64, randomB64, jwsSign, jwsDecode, jwsVerify, importPubJwk, importPrivJwk,
  importRawPub, rawPub, thumbprint, didJwk, parseDidJwk
} from './crypto.js';
import { ISSUERS, DEMO_PRIVATE, VCT_ID, VCT_EMP } from './issuers.js';

const pubCache = new Map();
export async function issuerPub(iss) {
  if (!ISSUERS[iss]) return null;
  if (!pubCache.has(iss)) pubCache.set(iss, await importPubJwk(ISSUERS[iss].jwk));
  return pubCache.get(iss);
}

/* ======================= SD-JWT ======================= */
// كل حقل = disclosure بصيغة base64url(JSON [salt, name, value])، والـ payload يحمل بصماتها فقط
/**
 * يصدر SD-JWT: كل حقل في disclosure منفصل، والتوقيع يغطي بصماتها فقط.
 * الحامل يكشف لاحقًا الحقول اللي يختارها بدون ما يكسر التوقيع.
 */
export async function makeSdJwt(priv, { iss, vct, sd, plain = {}, cnf, iat, exp }) {
  const disclosures = {};
  const digests = [];
  for (const [name, value] of Object.entries(sd)) {
    const d = b64u.encJSON([randomB64(16), name, value]);
    disclosures[name] = d;
    digests.push(await sha256b64(d));
  }
  digests.sort();
  const payload = { iss, vct, iat, ...(exp ? { exp } : {}), ...plain, cnf: { jwk: cnf }, _sd: digests, _sd_alg: 'sha-256' };
  const jwt = await jwsSign(priv, { typ: 'dc+sd-jwt' }, payload);
  return { jwt, disclosures };
}

// العرض: التوقيع الأصلي + الحقول اللي اختارها الحامل فقط
export const presentSd = (cred, names) =>
  [cred.jwt, ...names.map(n => cred.disclosures[n]).filter(Boolean), ''].join('~');

/**
 * يتحقق من عرض SD-JWT: ختم الجهة المصدرة، وإن كل حقل مكشوف بصمته موجودة في الختم، والصلاحية.
 * @returns {Promise<{ok:boolean, issuerOk:boolean, disclosuresOk:boolean, expired:boolean, claims:object, payload:object}>}
 */
export async function verifySd(presentation, { now, vct }) {
  const out = { ok: false, issuerOk: false, disclosuresOk: false, expired: false, claims: {}, payload: null };
  const parts = String(presentation || '').split('~');
  const discs = parts.slice(1).filter(Boolean);
  let dec;
  try { dec = jwsDecode(parts[0]); } catch (e) { return out; }
  out.payload = dec.payload;
  const pub = await issuerPub(dec.payload.iss);
  if (!pub) return out;
  out.issuerOk = (await jwsVerify(pub, parts[0])).ok && (!vct || dec.payload.vct === vct);
  const seen = new Set();
  let dOk = true;
  for (const d of discs) {
    const dg = await sha256b64(d);
    if (!Array.isArray(dec.payload._sd) || !dec.payload._sd.includes(dg) || seen.has(dg)) { dOk = false; continue; }
    seen.add(dg);
    try {
      const arr = b64u.decJSON(d);
      if (!Array.isArray(arr) || arr.length !== 3) throw 0;
      out.claims[arr[1]] = arr[2];
    } catch (e) { dOk = false; }
  }
  out.disclosuresOk = dOk;
  out.expired = typeof dec.payload.exp === 'number' && dec.payload.exp < now;
  out.ok = out.issuerOk && dOk && !out.expired;
  return out;
}

/* ============== الجهات المُصدِرة (محاكاة) ============== */
export async function issueIdentity(holderJwk, person, now) {
  const priv = await importPrivJwk(DEMO_PRIVATE['nafath-sim']);
  return makeSdJwt(priv, {
    iss: 'nafath-sim', vct: VCT_ID, iat: now, exp: now + 365 * 86400, cnf: holderJwk,
    sd: { fullName: person.fullName, firstName: person.firstName, idNumber: person.idNumber, birthDate: person.birthDate }
  });
}
export async function issueEmployment(holderJwk, job, now, { expired = false } = {}) {
  const priv = await importPrivJwk(DEMO_PRIVATE['unitedac-sim']);
  return makeSdJwt(priv, {
    iss: 'unitedac-sim', vct: VCT_EMP, iat: now - 86400 * 200,
    exp: expired ? now - 86400 * 3 : now + 180 * 86400, cnf: holderJwk,
    sd: { employer: job.employer, role: job.role, employeeNo: job.employeeNo }
  });
}

/* ======================= الطلب ======================= */
// الحامل يوقّع الطلب كاملًا: الشركة المستلمة، nonce منها، وقت الانتهاء، وكل الحقول والإفصاحات
/**
 * الزائر يوقّع الطلب كاملًا بمفتاحه الخاص بهذه الشركة. أي تعديل (الدور، الفرع…) يكسر التوقيع.
 * الطلب صالح 5 دقائق، ومعه nonce لمرة وحدة من الشركة.
 */
export async function signRequest(holderPriv, holderJwk, body, now) {
  return jwsSign(holderPriv, { typ: 'zp-req+jwt' }, { ...body, holder: didJwk(holderJwk), iat: now, exp: now + 300 });
}

export const REQ_CHECKS = ['signature', 'audience', 'fresh', 'nonce', 'identity', 'disclosures', 'binding'];

/**
 * فحوص الطلب السبعة (REQ_CHECKS): التوقيع، الجهة، الحداثة، الـ nonce، ختم نفاذ، الإفصاح، والربط
 * (هوية نفاذ مربوطة بنفس مفتاح الموقّع). للمقاول: إثبات العمل كذلك.
 * @param {string} jws
 * @param {{aud:string, consumeNonce:Function, now:number}} o
 */
export async function verifyRequest(jws, { aud, consumeNonce, now }) {
  const checks = {};
  let r;
  try { r = jwsDecode(jws).payload; } catch (e) { return { ok: false, checks: { signature: false }, req: null }; }
  let holderJwk = null;
  try { holderJwk = parseDidJwk(r.holder); } catch (e) {}
  checks.signature = holderJwk ? (await jwsVerify(await importPubJwk(holderJwk), jws)).ok : false;
  checks.audience = r.aud === aud;
  checks.fresh = typeof r.exp === 'number' && r.exp >= now && typeof r.iat === 'number' && r.iat <= now + 60;
  // الـ nonce ينصرف مرة وحدة فقط، وبعد ما يثبت التوقيع
  checks.nonce = checks.signature && checks.audience ? !!(await consumeNonce(r.nonce, r)) : false;
  const nid = await verifySd(r.nid, { now, vct: VCT_ID });
  checks.identity = nid.issuerOk && !nid.expired;
  checks.disclosures = nid.disclosuresOk && ('fullName' in nid.claims || 'firstName' in nid.claims);
  const tp = holderJwk ? await thumbprint(holderJwk) : null;
  checks.binding = !!(tp && nid.payload?.cnf?.jwk && (await thumbprint(nid.payload.cnf.jwk)) === tp);

  let employment = null;
  if (r.role === 'contractor') {
    if (r.emp) {
      const e = await verifySd(r.emp, { now, vct: VCT_EMP });
      const bound = !!(tp && e.payload?.cnf?.jwk && (await thumbprint(e.payload.cnf.jwk)) === tp);
      employment = { ...e.claims, issuerOk: e.issuerOk, expired: e.expired, bound, ok: e.ok && bound, exp: e.payload?.exp };
    } else employment = { ok: false, missing: true };
  }
  const name = nid.claims.fullName || nid.claims.firstName || '';
  return {
    ok: REQ_CHECKS.every(k => checks[k]), checks, req: r, holderJwk, employment, name,
    firstOnly: !nid.claims.fullName && !!nid.claims.firstName,
    disclosed: Object.keys(nid.claims)
  };
}

/* ======================= التصريح ======================= */
// مطالبات مختصرة عشان الرمز يبقى صغير ومقروء: t نوع، b فرع، z مكان، e مرافقة، sc جدول، s رقم الحالة، k مفتاح الحامل
export const PASS_HEADER = { alg: 'ES256', typ: 'zp-pass' };
const KB_HEADER = { alg: 'ES256', typ: 'zp-kb' };

export async function holderKeyB64(jwk) { return b64u.enc(await rawPub(await importPubJwk(jwk))); }
export const issuePass = (companyPriv, claims) => jwsSign(companyPriv, { typ: 'zp-pass' }, claims);

/**
 * رمز البوابة: التصريح المختوم + توقيع جديد من الجوال على الوقت الحالي.
 * الصيغة: ZP1.<payload التصريح>.<ختم الشركة>.<{p,ts,a}>.<توقيع الجوال>
 * @param {CryptoKey} holderPriv  مفتاح الجوال الخاص بهذه الشركة
 * @param {string} passJws
 * @param {number} ts  الوقت بالثواني
 */
export async function presentPass(holderPriv, passJws, ts) {
  const { payload, parts } = jwsDecode(passJws);
  const kb = await jwsSign(holderPriv, { typ: 'zp-kb' }, { p: payload.jti, ts, a: 'zp-gate' });
  const kp = kb.split('.');
  return ['ZP1', parts[1], parts[2], kp[1], kp[2]].join('.');
}

/** يفك رمز البوابة إلى JWS التصريح و JWS إثبات الحامل. يرمي خطأ لو مو رمز Zero Pass. */
export function parseQR(s) {
  const p = String(s || '').trim().split('.');
  if (p.length !== 5 || p[0] !== 'ZP1') throw new Error('not a Zero Pass code');
  return {
    passJws: b64u.encJSON(PASS_HEADER) + '.' + p[1] + '.' + p[2],
    kbJws: b64u.encJSON(KB_HEADER) + '.' + p[3] + '.' + p[4]
  };
}

// تعديل محتوى الرمز مع إبقاء التوقيع القديم (لسيناريو التزوير)
export function tamperQR(qr, patch) {
  const p = qr.split('.');
  p[1] = b64u.encJSON({ ...b64u.decJSON(p[1]), ...patch });
  return p.join('.');
}

export function scheduleOk(sc, nowMs) {
  if (!sc) return true;
  const d = new Date(nowMs);
  const mins = d.getHours() * 60 + d.getMinutes();
  const toM = s => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  return sc.d.includes(d.getDay()) && mins >= toM(sc.f) && mins <= toM(sc.u);
}

/** الفحوص التسعة بالترتيب. أول فحص يفشل هو سبب الرفض المعروض. */
export const GATE_CHECKS = ['format', 'seal', 'holder', 'fresh', 'replay', 'branch', 'time', 'schedule', 'status'];

/**
 * الفحص الكامل لرمز البوابة. تستخدمه البوابة محليًا والشركة مركزيًا بنفس الكود.
 * ملاحظة الذرّية: قراءة seen وإضافة التوقيع إليها تصير بعد آخر await، فما تتداخل مع طلب ثاني.
 * @param {string} qr
 * @param {{companyPub:CryptoKey, status:{bits:Uint8Array}, branch:string, nowMs:number, seen:Set<string>, tolerance?:number}} o
 * @returns {Promise<{ok:boolean, res:object, firstFail:string|null, claims:object|null, kb:object|null, ms:number}>}
 */
export async function verifyAtGate(qr, { companyPub, status, branch, nowMs, seen, tolerance = 30 }) {
  const t0 = (globalThis.performance || Date).now();
  const res = Object.fromEntries(GATE_CHECKS.map(k => [k, false]));
  let parsed, c = null, kb = null;
  try { parsed = parseQR(qr); res.format = true; } catch (e) {}
  if (parsed) {
    const v = await jwsVerify(companyPub, parsed.passJws);
    res.seal = v.ok;
    try { c = jwsDecode(parsed.passJws).payload; } catch (e) {}
  }
  const now = Math.floor(nowMs / 1000);
  let kbSig = null;
  if (c) {
    try {
      const hk = await importRawPub(b64u.dec(c.k));
      const v = await jwsVerify(hk, parsed.kbJws);
      kb = v.payload || null;
      res.holder = v.ok && kb.p === c.jti && kb.a === 'zp-gate';
      kbSig = parsed.kbJws.split('.')[2];
    } catch (e) {}
    res.fresh = !!kb && typeof kb.ts === 'number' && Math.abs(now - kb.ts) <= tolerance;
    res.replay = !!kbSig && !seen.has(kbSig);
    res.branch = c.b === branch;
    res.time = now >= c.nbf && now <= c.exp;
    res.schedule = scheduleOk(c.sc, nowMs);
    res.status = !!status && Number.isInteger(c.s) && !getBit(status.bits, c.s);
  }
  if (res.holder && kbSig) seen.add(kbSig); // التوقيع ما ينفع مرتين، حتى لو انرفض
  const firstFail = GATE_CHECKS.find(k => !res[k]) || null;
  return { ok: !firstFail, res, firstFail, claims: c, kb, ms: (globalThis.performance || Date).now() - t0 };
}

/* ======================= قائمة الإلغاء ======================= */
// بأسلوب Bitstring Status List: كل تصريح له رقم، وبت واحد = ملغى
export const STATUS_SIZE = 4096;
export const newBits = (n = STATUS_SIZE) => new Uint8Array(n / 8);
export const getBit = (bits, i) => (bits[i >> 3] >> (i & 7)) & 1;
export function setBit(bits, i, v) { if (v) bits[i >> 3] |= 1 << (i & 7); else bits[i >> 3] &= ~(1 << (i & 7)); }

export const signStatus = (priv, { iss, bits, ver, iat }) =>
  jwsSign(priv, { typ: 'zp-status' }, { iss, lst: b64u.enc(bits), ver, iat });

export async function verifyStatus(pub, jws) {
  const v = await jwsVerify(pub, jws);
  if (!v.ok) return { ok: false };
  return { ok: true, bits: b64u.dec(v.payload.lst), ver: v.payload.ver, iat: v.payload.iat, iss: v.payload.iss };
}

/* ======================= بصمات ======================= */
export const fingerprint = obj => sha256b64(jcs(obj));
