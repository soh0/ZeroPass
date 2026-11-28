// اختبارات وحدات الأمان الجديدة: الأظرف المشفّرة، رموز HMAC، حزمة الثقة، وسياسة الدخول.
import test from 'node:test';
import assert from 'node:assert/strict';
import { genKey, pubJwk, nowSec, b64u, thumbprint } from '../src/core/crypto.js';
import { newBits, signStatus } from '../src/core/creds.js';
import { genBoxKey, boxPubJwk, seal, unseal, mac, macOk } from '../src/core/seal.js';
import { signTrust, verifyTrust, signMsg, openMsg, TYP } from '../src/core/proto.js';
import { checkPass, shownPresence } from '../src/core/access.js';

test('seal: only the recipient opens it, for the same purpose, untampered', async () => {
  const a = await genBoxKey(), b = await genBoxKey();
  const env = await seal(await boxPubJwk(a.publicKey), { name: 'خالد' }, 'request');
  assert.deepEqual(await unseal(a.privateKey, a.publicKey, env, 'request'), { name: 'خالد' });
  await assert.rejects(unseal(b.privateKey, b.publicKey, env, 'request'), 'another key');
  await assert.rejects(unseal(a.privateKey, a.publicKey, env, 'authz'), 'another purpose');
  const ct = b64u.dec(env.ct); ct[0] ^= 1;
  await assert.rejects(unseal(a.privateKey, a.publicKey, { ...env, ct: b64u.enc(ct) }, 'request'), 'tampered');
  assert.ok(!JSON.stringify(env).includes('خالد'));
});

test('seal: every envelope uses a fresh ephemeral key', async () => {
  const a = await genBoxKey();
  const jwk = await boxPubJwk(a.publicKey);
  const e1 = await seal(jwk, 1, 'x'), e2 = await seal(jwk, 1, 'x');
  assert.notEqual(e1.epk, e2.epk);
  assert.notEqual(e1.ct, e2.ct);
});

test('mac: proves knowledge of the secret over the canonical form', async () => {
  const secret = b64u.enc(crypto.getRandomValues(new Uint8Array(16)));
  const t = await mac(secret, { b: 2, a: 1 });
  assert.ok(await macOk(secret, { a: 1, b: 2 }, t), 'key order does not matter (JCS)');
  assert.equal(await macOk(secret, { a: 1, b: 3 }, t), false);
  assert.equal(await macOk(b64u.enc(new Uint8Array(16)), { a: 1, b: 2 }, t), false);
  assert.equal(await macOk(secret, { a: 1 }, 'not-base64!'), false);
});

async function company() {
  const k = await genKey(), b = await genBoxKey();
  const jwk = await pubJwk(k.publicKey);
  const status = await signStatus(k.privateKey, { iss: 'rawasi', bits: newBits(), ver: 1, iat: nowSec() });
  const jws = await signTrust(k.privateKey, { iss: 'rawasi', jwk, box: await boxPubJwk(b.publicKey), status, iat: nowSec() });
  return { k, jwk, jws, tp: await thumbprint(jwk) };
}

test('trust: accepted with the right pin, refused with another pin or another signer', async () => {
  const c = await company(), other = await company();
  assert.ok((await verifyTrust(c.jws, c.tp)).ok);
  assert.equal((await verifyTrust(c.jws, other.tp)).reason, 'pin');
  // نفس المحتوى بتوقيع مفتاح ثاني: البصمة تطابق لكن التوقيع ما يطابق
  const [h, p] = c.jws.split('.');
  const forged = h + '.' + p + '.' + other.jws.split('.')[2];
  assert.equal((await verifyTrust(forged, c.tp)).reason, 'signature');
});

test('messages: wrong type, stale time, or wrong key are refused', async () => {
  const k = await genKey(), x = await genKey();
  const jwk = await pubJwk(k.publicKey);
  const now = nowSec();
  const m = await signMsg(k.privateKey, TYP.settle, { a: 1, iat: now });
  assert.ok(await openMsg(jwk, m, TYP.settle, now));
  assert.equal(await openMsg(jwk, m, TYP.authz, now), null);
  assert.equal(await openMsg(jwk, m, TYP.settle, now + 600), null);
  assert.equal(await openMsg(await pubJwk(x.publicKey), m, TYP.settle, now), null);
});

test('access policy: every refusal reason, and exit rules', () => {
  const now = Date.now(), s = Math.floor(now / 1000);
  const gate = { branch: 'RUH', active: true };
  const pass = { branch: 'RUH', nbf: s - 60, exp: s + 3600, presence: 'outside', entries: 0, entry: 'multi' };
  const C = (p, o = {}) => checkPass(p, { gate, mode: 'in', nowMs: now, ...o });
  assert.equal(C(pass), null);
  assert.equal(C(null), 'unknown');
  assert.equal(C(pass, { gate: { ...gate, active: false } }), 'gate');
  assert.equal(C({ ...pass, revoked: true }), 'revoked');
  assert.equal(C({ ...pass, suspended: true }), 'suspended');
  assert.equal(C({ ...pass, branch: 'JED' }), 'branch');
  assert.equal(C({ ...pass, exp: s - 1 }), 'time');
  assert.equal(C({ ...pass, sched: { d: [(new Date().getDay() + 1) % 7], f: '00:00', u: '23:59' } }), 'schedule');
  assert.equal(C({ ...pass, presence: 'inside' }), 'inside');
  assert.equal(C({ ...pass, entry: 'single', entries: 1 }), 'used');
  // الخروج: مسموح بعد انتهاء الوقت، ومن حالة "غير مؤكد"، لكن مو لمن هو خارج
  assert.equal(C({ ...pass, presence: 'inside', exp: s - 10 }, { mode: 'out' }), null);
  assert.equal(C({ ...pass, presence: 'unknown' }, { mode: 'out' }), null);
  assert.equal(C(pass, { mode: 'out' }), 'not-inside');
});

test('presence shown on the dashboard: inside after expiry becomes unknown, never outside', () => {
  const s = Math.floor(Date.now() / 1000);
  assert.equal(shownPresence({ presence: 'inside', exp: s + 60 }, Date.now()), 'inside');
  assert.equal(shownPresence({ presence: 'inside', exp: s - 60 }, Date.now()), 'unknown');
  assert.equal(shownPresence({ presence: 'outside', exp: s - 60 }, Date.now()), 'outside');
});
