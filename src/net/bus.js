// ناقل الرسائل بين الأطراف:
// • BroadcastChannel: بين تبويبات نفس الجهاز، فوري وبدون خادم
// • المُرحّل (/api/relay/:room): بين أجهزة مختلفة في غرفة العرض نفسها
// الرسائل تتكرر عبر المسارين أحيانًا، فنحذف المكرر بمعرّفه.
// كل رسالة توصل المعالج ومعها via: 'local' (نفس الجهاز والمتصفح) أو 'relay' (من جهاز ثاني).
// المحفظة تستخدمه: تثق بمفتاح الشركة من نفس الجهاز، أما من جهاز ثاني فلازم بصمة من رمز QR.
// • داخل claude.ai (Artifact): الغرفة الحيّة تحل محل المُرحّل (net/room.js)، و via: 'admin'
//   لرسالة الثقة اللي المنصة تضمن إنها من صاحب العرض.
import { randomB64 } from '../core/crypto.js';
import { inArtifact, openRoomLink } from './room.js';

const CHANNEL = 'zero-pass-bus';
export const ROOM_RE = /^[A-Z0-9]{4,8}$/;
const SEND_TRIES = 5;

/**
 * مستطلع واحد لكل غرفة في الصفحة.
 * الصفحة اللي فيها أكثر من دور (التجربة: الشركة + البوابة) كانت تسأل المُرحّل مرة لكل دور،
 * يعني ضعف أو ثلاث أضعاف الطلبات. الحين كل الأدوار في الصفحة تشترك في نفس الاستطلاع،
 * وكل ناقل يطبّق فلترته (المكرر، والمستلم) على نفس الرسائل.
 */
const pollers = new Map();
function relayPoller(room) {
  let P = pollers.get(room);
  if (P) return P;
  P = { subs: new Set(), statusSubs: new Set(), cursor: null, fails: 0, timer: null, status: 'connecting' };
  const setS = st => { if (st !== P.status) { P.status = st; P.statusSubs.forEach(f => f(st)); } };
  async function poll() {
    if (!P.subs.size) return;
    try {
      const q = P.cursor ? '?after=' + encodeURIComponent(P.cursor) : '';
      const r = await fetch('/api/relay/' + room + q, { cache: 'no-store' });
      if (!r.ok) throw new Error('relay ' + r.status);
      const j = await r.json();
      P.cursor = j.cursor;
      j.msgs.forEach(m => P.subs.forEach(f => f(m)));
      P.fails = 0;
      setS('online');
    } catch (e) {
      P.fails++;
      if (P.fails > 1) setS('offline');
    }
    if (!P.subs.size) return;
    const hidden = typeof document !== 'undefined' && document.hidden;
    P.timer = setTimeout(poll, hidden ? 4000 : Math.min(900 * (1 + P.fails), 6000));
  }
  /** اشتراك ناقل: يرجّع دالة إلغاء. آخر واحد يطلع يوقف الاستطلاع. */
  P.join = (onMsg, onStatus) => {
    P.subs.add(onMsg); P.statusSubs.add(onStatus);
    onStatus(P.status);
    if (!P.timer && P.subs.size === 1) poll();
    return () => {
      P.subs.delete(onMsg); P.statusSubs.delete(onStatus);
      if (!P.subs.size) { clearTimeout(P.timer); P.timer = null; pollers.delete(room); }
    };
  };
  pollers.set(room, P);
  return P;
}

export function createBus({ room, role, id, local = false }) {
  const me = role + ':' + id;
  const handlers = new Map();
  const statusFns = new Set();
  const seen = new Set();
  const seenQ = [];
  const remote = room && !local;
  let status = remote ? 'connecting' : 'local';
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
  const roomKey = room || 'LOCAL';
  const link = remote && inArtifact() ? openRoomLink(roomKey, (m, via) => deliver(m, via), s => setStatus(s)) : null;

  const setStatus = s => { if (s !== status) { status = s; statusFns.forEach(f => f(s)); } };
  const remember = mid => {
    seen.add(mid); seenQ.push(mid);
    if (seenQ.length > 600) seen.delete(seenQ.shift());
  };

  function deliver(msg, via) {
    if (!msg || msg.room !== roomKey || seen.has(msg.id)) return;
    remember(msg.id);
    if (msg.from === me) return;
    const to = msg.to || '*';
    if (to !== '*' && to !== role && to !== id && to !== me) return;
    const meta = { ...msg, via, age: msg.age || 0 }; // age: عمر الرسالة عند المُرحّل (0 للمحلية)
    (handlers.get(msg.type) || []).forEach(fn => { try { fn(msg.data, meta); } catch (e) { console.error(e); } });
    (handlers.get('*') || []).forEach(fn => fn(msg.data, meta));
  }
  if (bc) bc.onmessage = e => deliver(e.data, 'local');

  /**
   * @param {{local?: boolean}} [opts] local: true يرسل عبر BroadcastChannel فقط (نفس المتصفح)،
   *   للأسرار مثل رمز تسجيل البوابة اللي لازم ما تمر على المُرحّل.
   * @returns {Promise<object>} الرسالة، ومعها delivered: هل وصلت المُرحّل (أو محلية فقط).
   *   التسليم للطرف الثاني مو مضمون: الرسائل المهمة لها تأكيد استلام في طبقة التطبيق.
   */
  async function send(type, data, to = '*', { local = false } = {}) {
    const msg = { id: randomB64(9), room: roomKey, from: me, fromRole: role, to, type, data, ts: Date.now() };
    remember(msg.id);
    try { bc && bc.postMessage(msg); } catch (e) {}
    let delivered = !remote || local;
    if (remote && !local && link) {
      delivered = await link.send(msg);
      if (!delivered) setStatus('offline');
    } else if (remote && !local) {
      // شبكة الجوال تتقطع: 5 محاولات بانتظار يتضاعف (0.3، 0.6، 1.2، 2.4 ثانية)
      for (let i = 0; i < SEND_TRIES && !delivered; i++) {
        if (i) await new Promise(r => setTimeout(r, 300 * 2 ** (i - 1)));
        try {
          const r = await fetch('/api/relay/' + room, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg) });
          if (r.ok) delivered = true;
          else if (r.status === 400 || r.status === 413 || r.status === 429) break; // رفض نهائي (رسالة غلط، كبيرة، أو الغرفة ممتلئة)
        } catch (e) {}
      }
      setStatus(delivered ? 'online' : 'offline');
    }
    return Object.assign(msg, { delivered });
  }

  const leave = remote && !link ? relayPoller(room).join(m => deliver(m, 'relay'), s => setStatus(s)) : null;

  return {
    me, room: roomKey, role, id,
    send,
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(fn);
      return () => handlers.set(type, handlers.get(type).filter(f => f !== fn));
    },
    onStatus(fn) { statusFns.add(fn); fn(status); return () => statusFns.delete(fn); },
    get status() { return status; },
    close() { leave && leave(); bc && bc.close(); link && link.close(); }
  };
}
