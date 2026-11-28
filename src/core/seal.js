// الأظرف المشفّرة ورموز التحقق المشتركة (MAC)
// ----------------------------------------------------------------------------
// ليش هذا الملف موجود؟
//   المُرحّل (relay) صندوق رسائل مفتوح لكل من يعرف رمز الغرفة. التواقيع تمنع التزوير،
//   لكنها ما تمنع القراءة. فأي رسالة فيها بيانات شخصية (اسم الزائر في الطلب، أو الاسم
//   اللي يوصل لشاشة الحارس) لازم تنقفل في "ظرف" ما يفتحه إلا المستلم.
//
// الظرف (seal):
//   ECDH-ES على P-256 بمفتاح مؤقت لكل رسالة  →  HKDF-SHA256  →  AES-256-GCM
//   • المفتاح المؤقت يعطي سرية أمامية لكل رسالة: كشف رسالة ما يكشف غيرها.
//   • الغرض (purpose) يدخل في اشتقاق المفتاح وفي AAD، فظرف "طلب" ما ينفع يُفتح كـ"قرار بوابة".
//   • البصمة (salt) تربط الظرف بالمفتاح المؤقت ومفتاح المستلم معًا.
//
// رمز التحقق المشترك (HMAC-SHA256 على JCS):
//   يُستخدم في تسجيل البوابة: الأدمن يعطي البوابة سرًا لمرة وحدة عبر QR،
//   والطرفين يثبتون لبعض إنهم يعرفونه بدون ما يرسلونه في المُرحّل.
// ----------------------------------------------------------------------------
import { b64u, te, td, jcs, sha256 } from './crypto.js';

const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const pick = j => ({ crv: j.crv, kty: j.kty, x: j.x, y: j.y });

/* ---------- مفاتيح الصناديق (ECDH) ---------- */

/**
 * مفتاح صندوق جديد. الخاص غير قابل للتصدير، فيبقى داخل المتصفح.
 * @returns {Promise<{privateKey: CryptoKey, publicKey: CryptoKey}>}
 */
export const genBoxKey = () => subtle.generateKey(ECDH, false, ['deriveBits']);

/** المفتاح العام للصندوق بصيغة JWK (الحقول الأربعة فقط). */
export async function boxPubJwk(pub) { return pick(await subtle.exportKey('jwk', pub)); }

const importBoxPub = jwk => subtle.importKey('jwk', { ...pick(jwk), ext: true }, ECDH, true, []);

async function deriveAes(priv, pub, epkRaw, rcptRaw, purpose) {
  const shared = await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const salt = await sha256(concat(epkRaw, rcptRaw));
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('zp-seal-v1:' + purpose) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}
function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

/**
 * يقفل كائن JSON لمستلم واحد.
 * @param {object} rcptJwk   المفتاح العام لصندوق المستلم
 * @param {any}    obj       المحتوى
 * @param {string} purpose   غرض الظرف (مثل "request" أو "authz")، لازم يتطابق عند الفتح
 * @returns {Promise<{v:1, epk:string, iv:string, ct:string}>}
 */
export async function seal(rcptJwk, obj, purpose) {
  const rcpt = await importBoxPub(rcptJwk);
  const eph = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const epkRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  const rcptRaw = new Uint8Array(await subtle.exportKey('raw', rcpt));
  const key = await deriveAes(eph.privateKey, rcpt, epkRaw, rcptRaw, purpose);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(purpose) }, key, te.encode(JSON.stringify(obj))));
  return { v: 1, epk: b64u.enc(epkRaw), iv: b64u.enc(iv), ct: b64u.enc(ct) };
}

/**
 * يفتح ظرفًا بالمفتاح الخاص للمستلم. يرمي خطأ لو المفتاح أو الغرض غلط أو المحتوى معدّل.
 * @param {CryptoKey} priv     المفتاح الخاص للصندوق
 * @param {CryptoKey} pub      المفتاح العام للصندوق نفسه (يدخل في البصمة)
 * @param {object}    sealed   ناتج seal()
 * @param {string}    purpose
 */
export async function unseal(priv, pub, sealed, purpose) {
  if (!sealed || sealed.v !== 1) throw new Error('bad envelope');
  const epkRaw = b64u.dec(sealed.epk);
  const epk = await subtle.importKey('raw', epkRaw, ECDH, true, []);
  const rcptRaw = new Uint8Array(await subtle.exportKey('raw', pub));
  const key = await deriveAes(priv, epk, epkRaw, rcptRaw, purpose);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64u.dec(sealed.iv), additionalData: te.encode(purpose) }, key, b64u.dec(sealed.ct));
  return JSON.parse(td.decode(pt));
}

/* ---------- رموز التحقق المشتركة (HMAC) ---------- */

const hmacKey = secret => subtle.importKey('raw', b64u.dec(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

/** بصمة HMAC-SHA256 على الشكل القانوني (JCS) للكائن، بصيغة base64url. */
export async function mac(secret, obj) {
  return b64u.enc(new Uint8Array(await subtle.sign('HMAC', await hmacKey(secret), te.encode(jcs(obj)))));
}

/** تحقق بزمن ثابت (subtle.verify) من بصمة HMAC. */
export async function macOk(secret, obj, tag) {
  try { return await subtle.verify('HMAC', await hmacKey(secret), b64u.dec(tag), te.encode(jcs(obj))); }
  catch (e) { return false; }
}
