// ناقل غرفة claude.ai (net/room.js): التقسيم والتجميع، وقناة المشرفين، وتجاهل صدى نفس الصفحة.
import test from 'node:test';
import assert from 'node:assert/strict';

// غرفة مقلّدة: كل emit يوصل لكل المستمعين، مع حد 4 كيلوبايت وقناة 'zpt' للمشرف فقط
const listeners = [];
let admin = true;
const room = {
  async emit(topic, data) {
    if (new TextEncoder().encode(JSON.stringify(data)).length > 4096) throw { code: 'invalid_argument' };
    if (topic === 'zpt' && !admin) throw { code: 'not_permitted' };
    for (const l of listeners) if (l.topic === topic) l.fn({ topic, data, sameTab: l.page === current, isMe: false, peer: 'p' });
  },
  on(topic, fn) { const l = { topic, fn, page: registering }; listeners.push(l); return () => listeners.splice(listeners.indexOf(l), 1); },
  onConnection(fn) { setTimeout(() => fn(true), 1); return () => {}; }
};
room.join = async () => room;
globalThis.window = { claude: { use: async n => (n === 'room' ? room : null) } };
let registering = null, current = null;

const { inArtifact, openRoomLink } = await import('../src/net/room.js');

async function link(page) {
  const got = [];
  registering = page;
  const l = openRoomLink('LIVE', (m, via) => got.push({ m, via }), () => {});
  await new Promise(r => setTimeout(r, 5));
  return { got, send: async m => { current = page; const ok = await l.send(m); current = null; return ok; }, close: l.close };
}

test('room: detects the claude.ai frame', () => assert.ok(inArtifact()));

test('room: a large message is split under 4 KiB and reassembled', async () => {
  const a = await link('A'), b = await link('B');
  const big = { id: 'x1', type: 'request', data: { s: 'خالد'.repeat(1500) + 'x'.repeat(5000) } };
  assert.ok(await a.send(big));
  assert.deepEqual(b.got.at(-1), { m: big, via: 'relay' });
  assert.equal(a.got.length, 0, 'the sending page ignores its own echo');
  a.close(); b.close();
});

test('room: trust travels on the admin channel and arrives as via "admin"', async () => {
  const a = await link('A'), b = await link('B');
  assert.ok(await a.send({ id: 't1', type: 'trust', data: { jws: 'x' } }));
  assert.equal(b.got.at(-1).via, 'admin');
  admin = false;
  assert.ok(await a.send({ id: 't2', type: 'trust', data: {} }), 'a non-admin falls back to the ordinary channel');
  assert.equal(b.got.at(-1).via, 'relay', '…so phones treat it as unverified and ask to compare the company code');
  assert.ok(await a.send({ id: 'r1', type: 'request', data: {} }), 'but can send ordinary messages');
  assert.equal(b.got.at(-1).via, 'relay');
  admin = true;
  a.close(); b.close();
});
