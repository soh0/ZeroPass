// أدوات التشفير الأساسية: base64url، JCS، مفاتيح P-256، JWS (ES256)، did:jwk
// تعمل في المتصفح وفي Node 20+ (globalThis.crypto.subtle)

const subtle = globalThis.crypto.subtle;
export const te = new TextEncoder();
export const td = new TextDecoder();

/* ---------- base64url ---------- */
export const b64u = {
  enc(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(s) {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
    const p = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return Uint8Array.from(atob(p), c => c.charCodeAt(0));
  },
  encStr: s => b64u.enc(te.encode(s)),
  decStr: s => td.decode(b64u.dec(s)),
  encJSON: o => b64u.enc(te.encode(JSON.stringify(o))),
  decJSON: s => JSON.parse(td.decode(b64u.dec(s)))
};

/* ---------- JCS: RFC 8785 ---------- */
// ترتيب المفاتيح على كل المستويات (حسب وحدات UTF-16)، وتسلسل الأرقام بأسلوب ECMAScript
export function jcs(v) {
  if (v === null || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('JCS: non-finite number');
    return JSON.stringify(v);
  }
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(x => jcs(x === undefined ? null : x)).join(',') + ']';
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter(k => v[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
  }
  throw new Error('JCS: unsupported type ' + typeof v);
}

/* ---------- عشوائية ---------- */
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(n) {
  const out = [];
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 248 && out.length < n) out.push(ALPH[b % ALPH.length]); // 248 = 31×8 بدون انحياز
    }
  }
  return out.join('');
}
export const randomB64 = (bytes = 16) => b64u.enc(crypto.getRandomValues(new Uint8Array(bytes)));

/* ---------- تجزئة ---------- */
export async function sha256(data) {
  const u8 = typeof data === 'string' ? te.encode(data) : data;
  return new Uint8Array(await subtle.digest('SHA-256', u8));
}
export const sha256b64 = async data => b64u.enc(await sha256(data));

/* ---------- المفاتيح ---------- */
export const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG = { name: 'ECDSA', hash: 'SHA-256' };

// المفتاح الخاص غير قابل للتصدير افتراضيًا: يبقى داخل المتصفح ولا يطلع منه
export const genKey = (extractable = false) => subtle.generateKey(ALG, extractable, ['sign', 'verify']);

const pick = j => ({ crv: j.crv, kty: j.kty, x: j.x, y: j.y });
export async function pubJwk(pubKey) { return pick(await subtle.exportKey('jwk', pubKey)); }
export const importPubJwk = jwk => subtle.importKey('jwk', { ...pick(jwk), ext: true }, ALG, true, ['verify']);
export const importPrivJwk = jwk => subtle.importKey('jwk', jwk, ALG, false, ['sign']);
export async function rawPub(pubKey) { return new Uint8Array(await subtle.exportKey('raw', pubKey)); }
export const importRawPub = u8 => subtle.importKey('raw', u8, ALG, true, ['verify']);

// RFC 7638: بصمة المفتاح
export async function thumbprint(jwk) {
  const j = pick(jwk);
  return sha256b64(`{"crv":"${j.crv}","kty":"${j.kty}","x":"${j.x}","y":"${j.y}"}`);
}

/* ---------- did:jwk ---------- */
export const didJwk = jwk => 'did:jwk:' + b64u.encJSON(pick(jwk));
export function parseDidJwk(did) {
  if (typeof did !== 'string' || !did.startsWith('did:jwk:')) throw new Error('not did:jwk');
  const j = b64u.decJSON(did.slice(8).split('#')[0]);
  if (j.kty !== 'EC' || j.crv !== 'P-256') throw new Error('unsupported key');
  return pick(j);
}

/* ---------- JWS compact (ES256) ---------- */
// التوقيع على البايتات المرمَّزة نفسها، فما يحتاج أي canonicalization
export async function jwsSign(priv, header, payload) {
  const h = b64u.encJSON({ alg: 'ES256', ...header });
  const p = b64u.encJSON(payload);
  const s = new Uint8Array(await subtle.sign(SIG, priv, te.encode(h + '.' + p)));
  return h + '.' + p + '.' + b64u.enc(s);
}
export function jwsDecode(jws) {
  const parts = String(jws).split('.');
  if (parts.length !== 3) throw new Error('bad JWS');
  return { header: b64u.decJSON(parts[0]), payload: b64u.decJSON(parts[1]), parts };
}
export async function jwsVerify(pub, jws) {
  try {
    const { header, payload, parts } = jwsDecode(jws);
    if (header.alg !== 'ES256') return { ok: false, header, payload };
    const ok = await subtle.verify(SIG, pub, b64u.dec(parts[2]), te.encode(parts[0] + '.' + parts[1]));
    return { ok, header, payload };
  } catch (e) {
    return { ok: false };
  }
}

export const nowSec = (offsetMs = 0) => Math.floor((Date.now() + offsetMs) / 1000);
