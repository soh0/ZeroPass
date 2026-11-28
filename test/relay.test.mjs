import test from 'node:test';
import assert from 'node:assert/strict';
import { postMessage, getMessages } from '../server/relay-core.mjs';

const memStore = () => {
  const m = new Map();
  return { list: async p => [...m.keys()].filter(k => k.startsWith(p)), get: async k => m.get(k), set: async (k, v) => m.set(k, v), del: async k => m.delete(k) };
};

test('relay: messages arrive in order and the cursor advances', async () => {
  const s = memStore();
  let [st, r] = await getMessages(s, 'ROOM1', null);
  assert.equal(st, 200);
  const c0 = r.cursor;
  await postMessage(s, 'ROOM1', JSON.stringify({ id: 'a1', type: 'hello', data: 1 }));
  await new Promise(r => setTimeout(r, 3));
  await postMessage(s, 'ROOM1', JSON.stringify({ id: 'a2', type: 'hello', data: 2 }));
  [st, r] = await getMessages(s, 'ROOM1', c0);
  assert.deepEqual(r.msgs.map(m => m.data), [1, 2]);
  [st, r] = await getMessages(s, 'ROOM1', r.cursor);
  assert.equal(r.msgs.length, 0);
});

test('relay: rooms are isolated and input is validated', async () => {
  const s = memStore();
  await postMessage(s, 'ROOMA', JSON.stringify({ id: 'x', type: 't' }));
  const [, r] = await getMessages(s, 'ROOMB', null);
  assert.equal(r.msgs.length, 0);
  assert.equal((await postMessage(s, 'bad room', '{}'))[0], 400);
  assert.equal((await postMessage(s, 'ROOMA', 'x'.repeat(60000)))[0], 413);
  assert.equal((await postMessage(s, 'ROOMA', '{"type":1}'))[0], 400);
});

test('relay: a flooded room is capped', async () => {
  const store = memStore();
  let ok = 0, full = 0;
  for (let i = 0; i < 1600; i++) {
    const [st] = await postMessage(store, 'FLOOD', JSON.stringify({ id: 'f' + i, type: 'spam' }));
    if (st === 200) ok++; else if (st === 429) full++;
  }
  assert.equal(ok, 1500);
  assert.equal(full, 100);
});

test('relay: each message carries its age on the server clock', async () => {
  const store = memStore();
  await postMessage(store, 'AGES', JSON.stringify({ id: 'a1', type: 'x' }));
  await new Promise(r => setTimeout(r, 30));
  const [, j] = await getMessages(store, 'AGES', null);
  assert.ok(j.msgs[0].age >= 25 && j.msgs[0].age < 2000);
});
