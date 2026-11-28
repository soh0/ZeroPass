// منطق المُرحّل: صندوق رسائل مؤقت لكل غرفة عرض.
// ينقل كائنات موقّعة فقط؛ ما يقدر يزوّر شي لأن كل طرف يتحقق من التواقيع بنفسه.
// المخزن: Netlify Blobs في الإنتاج، وذاكرة عادية في خادم التطوير.

export const ROOM_RE = /^[A-Z0-9]{4,8}$/;
/** أكبر رسالة حقيقية (الطلب الموقّع) حوالي 4 كيلوبايت. 16 كيلوبايت تكفي بمسافة، وتحد حجم الإغراق. */
const MAX_BYTES = 16 * 1024;
const TTL_MS = 15 * 60 * 1000;
const MAX_BATCH = 60;
/** حد الرسائل في الغرفة خلال مدة الاحتفاظ: عرض فيه 50 جوال يحتاج أقل من 1000. يمنع إغراق الغرفة. */
const MAX_ROOM_MSGS = 1500;

const pad = n => String(n).padStart(13, '0');

export async function postMessage(store, room, raw) {
  if (!ROOM_RE.test(room || '')) return [400, { error: 'bad room' }];
  if (typeof raw !== 'string' || raw.length > MAX_BYTES) return [413, { error: 'too large' }];
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return [400, { error: 'bad json' }]; }
  if (!msg || typeof msg.type !== 'string' || typeof msg.id !== 'string' || msg.id.length > 40) return [400, { error: 'bad message' }];
  const floor = `${room}/${pad(Date.now() - TTL_MS)}`;
  const live = (await store.list(room + '/')).filter(k => k > floor).length;
  if (live >= MAX_ROOM_MSGS) { await sweep(store, room); return [429, { error: 'room full' }]; }
  const key = `${room}/${pad(Date.now())}-${msg.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)}`;
  await store.set(key, { ...msg, room });
  if (Math.random() < 0.1) await sweep(store, room);
  return [200, { ok: true }];
}

export async function getMessages(store, room, after) {
  if (!ROOM_RE.test(room || '')) return [400, { error: 'bad room' }];
  const floor = `${room}/${pad(Date.now() - TTL_MS)}`;
  // أول اتصال: آخر ٢٠ ثانية فقط، عشان الجهاز الجديد ما يعيد رسائل قديمة
  const since = after && /^[0-9]{13}-[A-Za-z0-9_-]*$/.test(after) ? `${room}/${after}` : `${room}/${pad(Date.now() - 20000)}`;
  const keys = (await store.list(room + '/')).filter(k => k > since && k > floor).sort().slice(0, MAX_BATCH);
  // نجيب الرسائل بالتوازي: على Netlify Blobs كل قراءة طلب شبكة، والتتابع كان يبطّئ الغرف الزحمة
  // age: كم صار للرسالة عند المُرحّل (بساعة الخادم وحدها). الجهاز اللي فتح للتو يعرف إن هذي رسالة قديمة.
  const t = Date.now();
  const msgs = (await Promise.all(keys.map(async k => {
    const m = await store.get(k);
    return m && { ...m, age: Math.max(0, t - Number(k.slice(room.length + 1, room.length + 14))) };
  }))).filter(Boolean);
  const cursor = keys.length ? keys[keys.length - 1].slice(room.length + 1) : (after || pad(Date.now() - 5000) + '-');
  return [200, { msgs, cursor }];
}

async function sweep(store, room) {
  const floor = `${room}/${pad(Date.now() - TTL_MS)}`;
  for (const k of await store.list(room + '/')) if (k < floor) await store.del(k);
}
