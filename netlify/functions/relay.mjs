// Netlify Function: /api/relay/:room
// POST  رسالة جديدة للغرفة     GET ?after=<cursor>  الرسائل الجديدة
import { getStore } from '@netlify/blobs';
import { postMessage, getMessages } from '../../server/relay-core.mjs';

export default async (req, context) => {
  const blobs = getStore({ name: 'zp-relay', consistency: 'strong' });
  const store = {
    list: async prefix => (await blobs.list({ prefix })).blobs.map(b => b.key),
    get: key => blobs.get(key, { type: 'json' }),
    set: (key, val) => blobs.setJSON(key, val),
    del: key => blobs.delete(key)
  };
  const room = context.params.room;
  let out;
  if (req.method === 'POST') out = await postMessage(store, room, await req.text());
  else if (req.method === 'GET') out = await getMessages(store, room, new URL(req.url).searchParams.get('after'));
  else out = [405, { error: 'method' }];
  return new Response(JSON.stringify(out[1]), {
    status: out[0],
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
};

export const config = { path: '/api/relay/:room' };
