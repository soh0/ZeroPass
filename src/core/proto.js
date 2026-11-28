// بروتوكول الرسائل بين الأجهزة: حزمة الثقة، ورسائل البوابة الموقّعة
// ----------------------------------------------------------------------------
// كل رسالة تغيّر حالة عند الشركة لازم تكون موقّعة بمفتاح معروف:
//   • حزمة الثقة (trust): الشركة توقّعها بمفتاحها، وفيها مفتاح الصندوق وقائمة الإلغاء.
//     المستلم يقارن بصمة المفتاح بالبصمة اللي وصلته من قناة موثوقة (رمز QR على الشاشة).
//   • رسائل البوابة: توقّعها البوابة بمفتاحها المسجّل عند الشركة وقت الإقران.
// بهذا، أي أحد يعرف رمز الغرفة يقدر يرسل رسائل، لكن ما يقدر يغيّر شي.
// ----------------------------------------------------------------------------
import { jwsSign, jwsVerify, jwsDecode, importPubJwk, thumbprint, b64u } from './crypto.js';
import { verifyStatus } from './creds.js';

/** أنواع الرسائل الموقّعة (قيمة typ في ترويسة JWS). */
export const TYP = {
  trust: 'zp-trust',          // الشركة → الجميع: مفتاحها، مفتاح صندوقها، قائمة الإلغاء
  authzReq: 'zp-authz-req',   // البوابة → الشركة: "هذا الرمز، أسمح له؟"
  authz: 'zp-authz',          // الشركة → البوابة (داخل ظرف): القرار + الاسم للحارس
  settle: 'zp-settle',        // البوابة → الشركة: الحارس أكد العبور / رفض / ألغى
  settled: 'zp-settled',      // الشركة → البوابة: تم التسجيل
  undo: 'zp-undo',            // البوابة → الشركة: تصحيح تأكيد خاطئ
  attempt: 'zp-attempt',      // البوابة → الشركة: محاولة رُفضت محليًا
  offline: 'zp-offline',      // البوابة → الشركة: دخول سُجّل يدويًا وقت انقطاع الاتصال
  offlineOk: 'zp-offline-ok',  // الشركة → البوابة: استلمنا التسجيل اليدوي (تنحذف من طابورها)
  wallet: 'zp-wallet',        // الشركة → محفظة: قرار، دعوة، حالة تصريح، رمز تحقق، تأكيد استلام أو حذف
  scenario: 'zp-scenario'     // سيناريوهات العرض: البوابة → الشركة (طلب)، والشركة → الجميع (تنفيذ)
};

/** أقصى فرق مقبول بين ساعة المرسل والمستلم لرسائل البوابة (ثواني). */
export const MSG_SKEW = 120;

/**
 * رمز الشركة: 9 أرقام مشتقة من بصمة مفتاحها، يقارنها الزائر بعينه مع شاشة الشركة.
 * نفس فكرة رمز الاقتران في البلوتوث: لو أحد في الغرفة أرسل مفتاح مزيّف، رمزه يطلع مختلف.
 * (30 بت: يكفي لمقارنة بشرية في العرض. البصمة الكاملة تنحفظ بعد التأكيد.)
 * @param {string} tp بصمة RFC 7638 بصيغة base64url
 */
export function shortCode(tp) {
  const b = b64u.dec(tp);
  const n = (((b[0] << 22) | (b[1] << 14) | (b[2] << 6) | (b[3] >> 2)) >>> 0) % 1e9;
  const s = String(n).padStart(9, '0');
  return s.slice(0, 3) + ' ' + s.slice(3, 6) + ' ' + s.slice(6);
}

/** توقيع رسالة بروتوكول. */
export const signMsg = (priv, typ, payload) => jwsSign(priv, { typ }, payload);

/**
 * التحقق من رسالة بروتوكول: التوقيع، والنوع، والحداثة.
 * @returns {Promise<object|null>} الـ payload لو سليمة، وإلا null
 */
export async function openMsg(pubOrJwk, jws, typ, nowSec, skew = MSG_SKEW) {
  try {
    const pub = pubOrJwk && pubOrJwk.type === 'public' ? pubOrJwk : await importPubJwk(pubOrJwk);
    const v = await jwsVerify(pub, jws);
    if (!v.ok || v.header.typ !== typ) return null;
    if (typeof v.payload.iat !== 'number' || Math.abs(nowSec - v.payload.iat) > skew) return null;
    return v.payload;
  } catch (e) { return null; }
}

/** يقرأ حقلًا من رسالة بدون تحقق (مثل gid لمعرفة أي مفتاح نستخدم). */
export function peek(jws) { try { return jwsDecode(jws).payload; } catch (e) { return {}; } }

/* ---------- حزمة الثقة ---------- */

/**
 * الشركة توقّع حزمة الثقة بمفتاحها. الحزمة تحمل المفتاح العام نفسه (توقيع ذاتي)،
 * والمستلم ما يثق فيها إلا لو بصمة المفتاح تطابق البصمة المثبّتة عنده.
 */
export const signTrust = (priv, { iss, jwk, box, status, iat }) =>
  jwsSign(priv, { typ: TYP.trust }, { iss, jwk, box, st: status, iat });

/**
 * يتحقق من حزمة الثقة.
 * @param {string} jws
 * @param {string|null} pin  بصمة مفتاح الشركة المتوقعة (RFC 7638). null = ما فيه تثبيت بعد.
 * @returns {Promise<{ok:boolean, reason?:string, tp?:string, jwk?:object, box?:object, pub?:CryptoKey, status?:object, iat?:number}>}
 */
export async function verifyTrust(jws, pin) {
  let p;
  try { p = jwsDecode(jws).payload; } catch (e) { return { ok: false, reason: 'format' }; }
  if (!p || !p.jwk || !p.box || !p.st) return { ok: false, reason: 'format' };
  const tp = await thumbprint(p.jwk);
  if (pin && pin !== tp) return { ok: false, reason: 'pin', tp };
  const pub = await importPubJwk(p.jwk);
  const v = await jwsVerify(pub, jws);
  if (!v.ok || v.header.typ !== TYP.trust) return { ok: false, reason: 'signature', tp };
  const status = await verifyStatus(pub, p.st);
  if (!status.ok) return { ok: false, reason: 'status', tp };
  return { ok: true, tp, jwk: p.jwk, box: p.box, pub, status, iat: p.iat, iss: p.iss };
}
