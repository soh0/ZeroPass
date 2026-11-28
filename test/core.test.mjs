import test from 'node:test';
import assert from 'node:assert/strict';
import { jcs, b64u, genKey, pubJwk, didJwk, parseDidJwk, jwsSign, jwsVerify, nowSec } from '../src/core/crypto.js';
import {
  issueIdentity, issueEmployment, presentSd, verifySd, signRequest, verifyRequest, issuePass, presentPass,
  verifyAtGate, tamperQR, holderKeyB64, newBits, setBit, signStatus, verifyStatus
} from '../src/core/creds.js';
import { VCT_ID } from '../src/core/issuers.js';

const PERSON = { fullName: 'خالد سعد العمري', firstName: 'خالد', idNumber: '1000000000', birthDate: '1995-01-01' };
const JOB = { employer: 'شركة التكييف المتحدة', role: 'فني صيانة', employeeNo: 'UA-4471' };

async function holder() {
  const k = await genKey();
  return { priv: k.privateKey, jwk: await pubJwk(k.publicKey) };
}

test('JCS: RFC 8785 ordering and nested objects keep every key', () => {
  assert.equal(jcs({ b: 2, a: { d: [1, 'x', null], c: true } }), '{"a":{"c":true,"d":[1,"x",null]},"b":2}');
  assert.equal(jcs({ '€': 1, '\r': 2, 1: 3 }), '{"\\r":2,"1":3,"€":1}');
  assert.equal(jcs({ n: 1e21, f: 0.000001 }), '{"f":0.000001,"n":1e+21}');
  assert.throws(() => jcs({ x: NaN }));
});

test('private keys are non-extractable', async () => {
  const k = await genKey();
  assert.equal(k.privateKey.extractable, false);
});

test('did:jwk round-trips', async () => {
  const h = await holder();
  assert.deepEqual(parseDidJwk(didJwk(h.jwk)), h.jwk);
});

test('SD-JWT: only chosen fields are revealed, tampering is caught', async () => {
  const h = await holder(), now = nowSec();
  const cred = await issueIdentity(h.jwk, PERSON, now);
  const pres = presentSd(cred, ['firstName']);
  const v = await verifySd(pres, { now, vct: VCT_ID });
  assert.ok(v.ok);
  assert.deepEqual(Object.keys(v.claims), ['firstName']);
  assert.ok(!pres.includes(b64u.encStr('1000000000').slice(0, 8)));
  // تزوير قيمة مكشوفة
  const parts = pres.split('~');
  const [salt] = b64u.decJSON(parts[1]);
  parts[1] = b64u.encJSON([salt, 'firstName', 'سالم']);
  assert.equal((await verifySd(parts.join('~'), { now, vct: VCT_ID })).disclosuresOk, false);
});

async function makeRequest(h, over = {}, nowOverride) {
  const now = nowOverride ?? nowSec();
  const nid = await issueIdentity(h.jwk, PERSON, now);
  const emp = await issueEmployment(h.jwk, JOB, now, { expired: over.empExpired });
  const body = {
    id: 'REQ-1', aud: 'rawasi', nonce: 'N1', kind: 'request', role: 'contractor', branch: 'RUH', purpose: 'maint',
    nid: presentSd(nid, ['fullName']), emp: presentSd(emp, ['employer', 'role']), ...over.body
  };
  return signRequest(h.priv, h.jwk, body, now);
}

test('request: full signature, nonce single-use, binding', async () => {
  const h = await holder(), now = nowSec();
  const used = new Set();
  const consumeNonce = n => (n === 'N1' && !used.has(n) ? (used.add(n), true) : false);
  const jws = await makeRequest(h);
  const v = await verifyRequest(jws, { aud: 'rawasi', consumeNonce, now });
  assert.ok(v.ok, JSON.stringify(v.checks));
  assert.equal(v.name, PERSON.fullName);
  assert.ok(v.employment.ok);
  const again = await verifyRequest(jws, { aud: 'rawasi', consumeNonce, now });
  assert.equal(again.checks.nonce, false, 'replay must fail');
});

test('request: changing role to visitor breaks the signature', async () => {
  const h = await holder(), now = nowSec();
  const jws = await makeRequest(h);
  const p = jws.split('.');
  p[1] = b64u.encJSON({ ...b64u.decJSON(p[1]), role: 'visitor', branch: 'JED' });
  const v = await verifyRequest(p.join('.'), { aud: 'rawasi', consumeNonce: () => true, now });
  assert.equal(v.checks.signature, false);
  assert.equal(v.ok, false);
});

test('request: wrong audience, other holder identity, expired employment', async () => {
  const h = await holder(), other = await holder(), now = nowSec();
  const v1 = await verifyRequest(await makeRequest(h), { aud: 'othercorp', consumeNonce: () => true, now });
  assert.equal(v1.checks.audience, false);
  // هوية شخص ثاني موقّعة بمفتاح مختلف
  const nidOther = await issueIdentity(other.jwk, PERSON, now);
  const v2 = await verifyRequest(await makeRequest(h, { body: { nid: presentSd(nidOther, ['fullName']) } }), { aud: 'rawasi', consumeNonce: () => true, now });
  assert.equal(v2.checks.binding, false);
  const v3 = await verifyRequest(await makeRequest(h, { empExpired: true }), { aud: 'rawasi', consumeNonce: () => true, now });
  assert.ok(v3.ok);
  assert.equal(v3.employment.ok, false);
  assert.equal(v3.employment.expired, true);
});

async function setupPass(over = {}) {
  const company = await genKey();
  const h = await holder();
  const now = nowSec();
  const claims = {
    iss: 'rawasi', jti: 'P7K2QX', iat: now, nbf: now - 300, exp: now + 7200, t: 'v', b: 'RUH', z: 'Z7', s: 17,
    k: await holderKeyB64(h.jwk), ...over
  };
  const pass = await issuePass(company.privateKey, claims);
  const bits = newBits();
  const status = { bits };
  return { company, h, pass, status, now };
}

const gateOpts = (s, extra = {}) => ({ companyPub: s.company.publicKey, status: s.status, branch: 'RUH', nowMs: Date.now(), seen: new Set(), ...extra });

test('gate: valid pass is admitted, and the code is compact enough for a QR', async () => {
  const s = await setupPass();
  const qr = await presentPass(s.h.priv, s.pass, nowSec());
  assert.ok(qr.length < 560, 'QR length ' + qr.length);
  const v = await verifyAtGate(qr, gateOpts(s));
  assert.ok(v.ok, JSON.stringify(v.res));
});

test('gate: the seven failure scenarios', async () => {
  const s = await setupPass();
  const fresh = () => presentPass(s.h.priv, s.pass, nowSec());

  // ١ تزوير
  let v = await verifyAtGate(tamperQR(await fresh(), { z: 'ALL' }), gateOpts(s));
  assert.equal(v.firstFail, 'seal');
  // ٢ نسخ لجوال ثاني: مفتاح مختلف يوقّع
  const thief = await holder();
  v = await verifyAtGate(await presentPass(thief.priv, s.pass, nowSec()), gateOpts(s));
  assert.equal(v.firstFail, 'holder');
  // ٣ لقطة شاشة قديمة
  v = await verifyAtGate(await presentPass(s.h.priv, s.pass, nowSec() - 120), gateOpts(s));
  assert.equal(v.firstFail, 'fresh');
  // ٣ب نفس الرمز مرتين
  const seen = new Set();
  const once = await fresh();
  assert.ok((await verifyAtGate(once, gateOpts(s, { seen }))).ok);
  assert.equal((await verifyAtGate(once, gateOpts(s, { seen }))).firstFail, 'replay');
  // ٤ فرع خطأ
  v = await verifyAtGate(await fresh(), gateOpts(s, { branch: 'JED' }));
  assert.equal(v.firstFail, 'branch');
  // ٥ انتهاء الوقت (البوابة متقدمة ١٠ ساعات، والجوال كذلك)
  const later = Date.now() + 10 * 3600e3;
  v = await verifyAtGate(await presentPass(s.h.priv, s.pass, Math.floor(later / 1000)), gateOpts(s, { nowMs: later }));
  assert.equal(v.firstFail, 'time');
  // ٦ إلغاء
  setBit(s.status.bits, 17, 1);
  v = await verifyAtGate(await fresh(), gateOpts(s));
  assert.equal(v.firstFail, 'status');
});

test('gate: schedule for recurring contractor passes', async () => {
  const s = await setupPass({ sc: { d: [new Date().getDay()], f: '00:00', u: '23:59' } });
  assert.ok((await verifyAtGate(await presentPass(s.h.priv, s.pass, nowSec()), gateOpts(s))).ok);
  const s2 = await setupPass({ sc: { d: [(new Date().getDay() + 1) % 7], f: '08:00', u: '16:00' } });
  assert.equal((await verifyAtGate(await presentPass(s2.h.priv, s2.pass, nowSec()), gateOpts(s2))).firstFail, 'schedule');
});

test('status list is signed and tamper-evident', async () => {
  const k = await genKey();
  const bits = newBits();
  setBit(bits, 5, 1);
  const jws = await signStatus(k.privateKey, { iss: 'rawasi', bits, ver: 3, iat: nowSec() });
  const v = await verifyStatus(k.publicKey, jws);
  assert.ok(v.ok);
  assert.equal(v.bits[0], 32);
  const p = jws.split('.');
  p[1] = b64u.encJSON({ ...b64u.decJSON(p[1]), lst: b64u.enc(newBits()) });
  assert.equal((await verifyStatus(k.publicKey, p.join('.'))).ok, false);
});

test('generic JWS rejects a signature from another key', async () => {
  const a = await genKey(), b = await genKey();
  const jws = await jwsSign(a.privateKey, { typ: 'x' }, { hello: 1 });
  assert.ok((await jwsVerify(a.publicKey, jws)).ok);
  assert.equal((await jwsVerify(b.publicKey, jws)).ok, false);
});
