// اختبارات التدفق الكامل بدون متصفح: الشركة + ثلاث بوابات + محفظة، عبر ناقل في الذاكرة.
// كل اختبار هنا يقابل مشكلة كانت في نسخة 2.0 أو قرار من مراجعة التصميم.
import test from 'node:test';
import assert from 'node:assert/strict';
import { genKey, pubJwk, nowSec, randomCode } from '../src/core/crypto.js';
import { issueIdentity, issueEmployment, presentSd, signRequest, presentPass } from '../src/core/creds.js';
import { seal } from '../src/core/seal.js';
import { verifyTrust, openMsg, TYP } from '../src/core/proto.js';
import { createCompany } from '../src/apps/company-core.js';
import { createGateClient } from '../src/apps/gate-client.js';
import { createHub, until } from './helpers/membus.mjs';

const PERSON = { fullName: 'خالد سعد العمري', firstName: 'خالد', idNumber: '1000000000', birthDate: '1995-01-01' };
const JOB = { employer: 'شركة التكييف المتحدة', role: 'فني صيانة', employeeNo: 'UA-4471' };

/** يجهّز عالمًا كاملًا: شركة، بوابتين في الرياض، بوابة في جدة، ومحفظة معها تصريح ساري. */
async function world() {
  const hub = createHub();
  const wire = [];
  hub.tap(m => wire.push(m));
  const ns = 't' + randomCode(5);
  const co = await createCompany({ bus: hub.bus({ role: 'company', id: 'company' }), ns: ns + '-co' });
  const gates = {};
  for (const [k, b] of [['r1', 'RUH'], ['r2', 'RUH'], ['j1', 'JED']]) {
    const g = await createGateClient({ bus: hub.bus({ role: 'gate', id: k }), ns: ns + '-' + k });
    const pr = await co.createPairing({ branch: b });
    const res = await g.pair(pr.secret, co.tp);
    assert.ok(res.ok, 'pairing ' + k + ': ' + res.reason);
    gates[k] = g;
  }
  // المحفظة: تجيب حزمة الثقة، تثبّتها ببصمة الشركة، ثم ترسل طلبًا مشفّرًا
  const wb = hub.bus({ role: 'wallet', id: 'ZP-TEST' });
  const inbox = [];
  let t = null;
  // رسائل الشركة للمحفظة موقّعة ومربوطة برمز المحفظة: نقبلها فقط بعد التحقق، مثل المحفظة الحقيقية
  const signed = (type, tag) => wb.on(type, async d => {
    const b = t && await openMsg(t.pub, d?.jws, TYP.wallet, nowSec(), 300);
    if (b && b.t === type && b.w === 'ZP-TEST') inbox.push([tag, b.d]);
  });
  wb.on('trust', d => inbox.push(['trust', d]));
  signed('chal', 'chal'); signed('decision', 'decision'); signed('pass-status', 'status'); signed('request-ack', 'ack');
  await wb.send('trust-req', {}, 'company');
  const tr = await until(() => inbox.find(x => x[0] === 'trust'));
  t = await verifyTrust(tr[1].jws, co.tp);
  assert.ok(t.ok);
  const k = await genKey();
  const h = { priv: k.privateKey, jwk: await pubJwk(k.publicKey) };
  await wb.send('chal-req', { wallet: 'ZP-TEST', ref: 'r1' }, 'company');
  const ch = (await until(() => inbox.find(x => x[0] === 'chal')))[1];
  const now = nowSec();
  const nid = await issueIdentity(h.jwk, PERSON, now);
  const emp = await issueEmployment(h.jwk, JOB, now);
  const id = 'REQ-' + randomCode(5);
  const jws = await signRequest(h.priv, h.jwk, { id, aud: ch.aud, nonce: ch.nonce, kind: 'request', role: 'contractor', branch: 'RUH', purpose: 'maint', nid: presentSd(nid, ['fullName']), emp: presentSd(emp, ['employer', 'role']) }, now);
  await wb.send('request', { sealed: await seal(t.box, { jws, wallet: 'ZP-TEST' }, 'request'), wallet: 'ZP-TEST' }, 'company');
  await until(() => co.S.requests.find(r => r.id === id));
  const ap = await co.approve(id, { zone: 'Z7', durH: 2 });
  assert.ok(ap.ok);
  const pass = (await until(() => inbox.find(x => x[0] === 'decision' && x[1].pass)))[1].pass;
  const qr = () => presentPass(h.priv, pass, nowSec());
  const P = () => co.S.passes.find(p => p.jti === ap.jti);
  return { hub, wire, co, gates, qr, P, inbox, jti: ap.jti };
}

test('pairing: a gate needs the one-time secret; the secret works once and the wrong one fails', async () => {
  const hub = createHub();
  const co = await createCompany({ bus: hub.bus({ role: 'company', id: 'company' }), ns: 'tp-co' });
  const g1 = await createGateClient({ bus: hub.bus({ role: 'gate', id: 'a' }), ns: 'tp-a' });
  const g2 = await createGateClient({ bus: hub.bus({ role: 'gate', id: 'b' }), ns: 'tp-b' });
  const pr = await co.createPairing({ branch: 'RUH' });
  assert.equal((await g1.pair('AAAAAAAAAAAAAAAAAAAAAA', co.tp)).ok, false, 'random secret');
  assert.ok((await g1.pair(pr.secret, co.tp)).ok);
  assert.equal((await g2.pair(pr.secret, co.tp)).reason, 'used', 'second use of the same secret');
  const pr2 = await co.createPairing({ branch: 'RUH' });
  assert.equal((await g2.pair(pr2.secret, 'wrong-thumbprint')).reason, 'trust-pin', 'company key must match the printed thumbprint');
  assert.equal(co.S.gates.length, 1);
  assert.equal(g1.branch, 'RUH');
});

test('pairing: only staff with the gates permission can create a pairing code', async () => {
  const hub = createHub();
  const co = await createCompany({ bus: hub.bus({ role: 'company', id: 'company' }), ns: 'tp2-co' });
  co.setActor('e2'); // فهد: مضيف
  assert.equal((await co.createPairing({ branch: 'RUH' })).error, 'forbidden');
  co.setActor('e4'); // ماجد: أمن
  assert.ok((await co.createPairing({ branch: 'JED' })).ok);
});

test('privacy: the relay never sees the visitor name in the request or in the guard decision', async () => {
  const w = await world();
  const a = await w.gates.r1.authorize(await w.qr());
  assert.equal(a.name, PERSON.fullName, 'the paired gate can read the name');
  const onWire = JSON.stringify(w.wire);
  assert.ok(!onWire.includes(PERSON.fullName) && !onWire.includes(PERSON.firstName), 'name visible on the relay');
  assert.ok(!onWire.includes('fullName'), 'disclosure name visible on the relay');
});

test('central decision: the same code is refused at a second gate (cross-gate replay)', async () => {
  const w = await world();
  const code = await w.qr();
  const a = await w.gates.r1.authorize(code);
  assert.ok(a.ok, a.reason);
  const b = await w.gates.r2.authorize(code);
  assert.equal(b.ok, false);
  assert.equal(b.reason, 'replay');
});

test('scan is not entry: presence changes only when the guard confirms', async () => {
  const w = await world();
  const a = await w.gates.r1.authorize(await w.qr());
  assert.ok(a.ok);
  assert.equal(w.P().presence, 'outside', 'authorization alone must not mark the visitor inside');
  const s = await w.gates.r1.settle(a.aid, 'admit');
  assert.ok(s.ok);
  assert.equal(w.P().presence, 'inside');
  assert.equal(w.P().entries, 1);
  // دخول ثاني قبل الخروج يُرفض (منع الدخول المزدوج)، حتى من بوابة ثانية
  const again = await w.gates.r2.authorize(await w.qr());
  assert.equal(again.reason, 'inside');
  // الخروج يرجّعه "خارج"
  const out = await w.gates.r2.authorize(await w.qr(), 'out');
  assert.ok(out.ok, out.reason);
  assert.ok((await w.gates.r2.settle(out.aid, 'admit')).ok);
  assert.equal(w.P().presence, 'outside');
});

test('confirm re-checks everything: a revoke between scan and confirm blocks entry', async () => {
  const w = await world();
  const a = await w.gates.r1.authorize(await w.qr());
  assert.ok(a.ok);
  await w.co.revoke(w.jti, true);
  const s = await w.gates.r1.settle(a.aid, 'admit');
  assert.equal(s.ok, false);
  assert.equal(s.reason, 'revoked');
  assert.equal(w.P().presence, 'outside');
});

test('confirm after the 120-second window is refused, and a newer scan supersedes an older one', async () => {
  const w = await world();
  const a = await w.gates.r1.authorize(await w.qr());
  w.co.S.auths[a.aid].exp = Date.now() - 1;
  assert.equal((await w.gates.r1.settle(a.aid, 'admit')).reason, 'expired-auth');
  const b1 = await w.gates.r1.authorize(await w.qr());
  const b2 = await w.gates.r1.authorize(await w.qr());
  assert.equal((await w.gates.r1.settle(b1.aid, 'admit')).reason, 'state', 'superseded authorization');
  assert.ok((await w.gates.r1.settle(b2.aid, 'admit')).ok);
  assert.equal(w.P().entries, 1);
});

test('identity mismatch suspends the pass and tells the wallet', async () => {
  const w = await world();
  const a = await w.gates.r1.authorize(await w.qr());
  const s = await w.gates.r1.settle(a.aid, 'mismatch');
  assert.ok(s.suspended);
  assert.equal(w.P().suspended, true);
  assert.equal((await w.gates.r2.authorize(await w.qr())).reason, 'suspended');
  await until(() => w.inbox.find(x => x[0] === 'status' && x[1].suspended));
  assert.ok(w.co.unsuspend(w.jti).ok);
  assert.ok((await w.gates.r2.authorize(await w.qr())).ok);
});

test('undo: "did not cross" returns outside; "not sure" becomes unknown, never outside', async () => {
  const w = await world();
  let a = await w.gates.r1.authorize(await w.qr());
  await w.gates.r1.settle(a.aid, 'admit');
  assert.ok((await w.gates.r1.undo(a.aid, 'no')).ok);
  assert.equal(w.P().presence, 'outside');
  assert.equal(w.P().entries, 0);
  a = await w.gates.r1.authorize(await w.qr());
  await w.gates.r1.settle(a.aid, 'admit');
  assert.ok((await w.gates.r1.undo(a.aid, 'unknown')).ok);
  assert.equal(w.P().presence, 'unknown');
  assert.ok(w.co.S.log.some(l => l.kind === 'void' && l.crossed === 'unknown'));
});

test('retries are safe: the same confirm sent twice is applied once', async () => {
  const w = await world();
  const g = w.gates.r1;
  const a = await g.authorize(await w.qr());
  let settleMsg = null;
  w.hub.tap(m => { if (m.type === 'settle') settleMsg = m; });
  await g.settle(a.aid, 'admit');
  const replies = [];
  const spy = w.hub.bus({ role: 'gate', id: 'r1' }); // نفس معرّف البوابة: يستلم ردودها
  spy.on('settled', d => replies.push(d));
  await spy.send('settle', settleMsg.data, 'company');
  await until(() => replies.length === 1);
  assert.equal(w.P().entries, 1);
});

test('gates: wrong branch, deactivated gate, and an unregistered device', async () => {
  const w = await world();
  assert.equal((await w.gates.j1.authorize(await w.qr())).reason, 'branch');
  assert.ok(w.co.setGateActive(w.gates.r2.gid, false).ok);
  assert.equal((await w.gates.r2.authorize(await w.qr())).reason, 'gate');
  // جهاز ما تسجّل: رسائله تُتجاهل ولا تدخل السجل
  const before = w.co.S.log.length;
  const stranger = await createGateClient({ bus: w.hub.bus({ role: 'gate', id: 'x' }), ns: 'tx-stranger' });
  assert.equal(stranger.paired, false);
  assert.equal(w.co.S.log.length, before);
});

test('offline: the gate falls back, the manual entry is queued, sent later, and replays are flagged', async () => {
  const w = await world();
  const g = w.gates.r1;
  const code = await w.qr();
  g.setSimOffline(true);
  assert.equal((await g.authorize(code)).offline, true);
  await g.offlineEntry({ qr: code, outcome: 'admit', mode: 'in' });
  assert.equal(g.queued, 1);
  g.setSimOffline(false);
  await until(() => w.co.S.log.find(l => l.offline));
  assert.equal(g.queued, 0);
  assert.equal(w.P().presence, 'inside');
  // نفس الرمز يُستخدم يدويًا في بوابة ثانية وقت الانقطاع: يدخل السجل بس كتعارض للمراجعة
  w.gates.r2.setSimOffline(true);
  await w.gates.r2.offlineEntry({ qr: code, outcome: 'admit', mode: 'in' });
  w.gates.r2.setSimOffline(false);
  await until(() => w.co.S.log.find(l => l.offline && l.conflict === 'replay'));
});

test('trust: a forged company key is ignored after pinning', async () => {
  const w = await world();
  const before = w.gates.r1.tp;
  const fake = await createCompany({ bus: w.hub.bus({ role: 'company', id: 'evil' }), ns: 'tx-evil' });
  await fake.publishTrust();
  await new Promise(r => setTimeout(r, 50));
  assert.equal(w.gates.r1.tp, before);
  assert.ok((await w.gates.r1.authorize(await w.qr())).ok);
});

test('wallet messages are signed by the company and bound to one wallet; sync re-sends what was missed', async () => {
  const w = await world();
  const req = w.co.S.requests[0];
  // المحفظة فاتها القرار (كان الجوال مقفل): تسأل، والشركة تعيد القرار نفسه موقّعًا
  w.inbox.length = 0;
  await w.hub.bus({ role: 'wallet', id: 'ZP-TEST' }).send('sync-req', { wallet: 'ZP-TEST', ids: [req.id], jtis: [w.jti] }, 'company');
  const d = (await until(() => w.inbox.find(x => x[0] === 'decision')))[1];
  assert.equal(d.status, 'approved');
  assert.ok(d.pass);
  assert.ok(await until(() => w.inbox.find(x => x[0] === 'status' && x[1].jti === w.jti)));
  // أحد يسأل باسم محفظة ثانية عن نفس الطلب: ما يوصله شي
  const spy = w.hub.bus({ role: 'wallet', id: 'ZP-SPY' });
  const got = [];
  spy.on('decision', x => got.push(x));
  await spy.send('sync-req', { wallet: 'ZP-SPY', ids: [req.id] }, 'company');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(got.length, 0);
  // كل رسالة للمحفظة فيها توقيع، ما فيه رسالة بنص مكشوف قابل للتزوير
  const plain = w.wire.filter(m => ['decision', 'pass-status', 'chal', 'invite', 'withdraw-ok', 'request-ack'].includes(m.type) && !m.data?.jws);
  assert.equal(plain.length, 0);
});

test('a resent request is not created twice, and the company re-acknowledges it', async () => {
  const w = await world();
  const before = w.co.S.requests.length;
  const sent = w.wire.find(m => m.type === 'request');
  w.inbox.length = 0;
  await w.hub.bus({ role: 'wallet', id: 'ZP-TEST' }).send('request', sent.data, 'company');
  await until(() => w.inbox.find(x => x[0] === 'decision' || x[0] === 'ack'));
  assert.equal(w.co.S.requests.length, before);
});

test('demo scenarios: only a registered gate (signed) or the same browser can trigger them', async () => {
  const w = await world();
  const stranger = w.hub.bus({ role: 'gate', id: 'evil' });
  await stranger.send('scenario-req', { kind: 'revoke' }, 'company');
  await stranger.send('scenario', { kind: 'revoke' });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(w.P().revoked, false, 'a stranger cannot revoke');
  await w.gates.r1.requestScenario('revoke');
  await until(() => w.P().revoked);
  // البث للبوابات والمحافظ موقّع من الشركة
  const out = await until(() => { const x = w.wire.filter(m => m.type === 'scenario' && m.fromRole === 'company'); return x.length && x; });
  assert.ok(out.every(m => m.data?.jws));
});
