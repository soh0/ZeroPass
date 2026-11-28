// ناقل بديل للمُرحّل لما التطبيق يشتغل كصفحة Artifact على claude.ai
// ----------------------------------------------------------------------------
// claude.ai تعطي الصفحة "غرفة حيّة" (capability: room): كل اللي فاتحين نفس الصفحة الحين
// يسمعون بعض، بدون خادم من عندنا. نستخدمها بدل /api/relay بنفس شكل الرسائل.
//
// قناتين:
//   'zp'  لكل الرسائل. مفتوحة لكل المشاركين (Contributor وفوق) في إعداد النشر.
//   'zpt' لرسالة الثقة (حزمة مفتاح الشركة) فقط. تبقى للمشرفين (Editor وفوق)،
//         والمنصة نفسها تمنع غيرهم من الإرسال عليها. فاللي يوصل عليها أكيد من صاحب العرض،
//         ونعلّمه via: 'admin'، والمحفظة تثق فيه مثل رسالة من نفس الجهاز.
//
// حدود المنصة: 4 كيلوبايت للرسالة، والرسائل ما تنحفظ ولا تتكرر. الرسائل الكبيرة (الطلب
// الموقّع ~4 كيلوبايت) تنقسم أجزاء وتتجمع عند المستلم.
// ----------------------------------------------------------------------------
import { randomB64 } from '../core/crypto.js';

/** هل الصفحة تشتغل داخل عارض claude.ai (فيها window.claude.use)؟ */
export const inArtifact = () => typeof window !== 'undefined' && !!window.claude && typeof window.claude.use === 'function';

let lobbyP = null;
const lobby = () => (lobbyP ||= Promise.resolve().then(() => window.claude.use('room')).catch(() => null));

const TOPIC = 'zp', TRUST_TOPIC = 'zpt';
const PART_CHARS = 900;        // حرف عربي = 2 بايت، فالجزء يظل تحت حد 4 كيلوبايت بمسافة أمان
const PART_TTL_MS = 30e3;
const bytes = s => new TextEncoder().encode(s).length;

/**
 * يفتح اتصال الغرفة لغرفة عرض واحدة.
 * @param {string} roomKey  رمز الغرفة (مثل LIVE)
 * @param {(msg: object, via: 'relay'|'admin') => void} onMsg
 * @param {(s: 'connecting'|'online'|'offline') => void} onStatus
 */
export function openRoomLink(roomKey, onMsg, onStatus) {
  let closed = false;
  const offs = [];
  const parts = new Map();

  function handle(m, via) {
    if (closed || !m || m.sameTab) return; // نفس الصفحة توصلها عبر BroadcastChannel
    let d = m.data;
    if (d && typeof d.c === 'string') {
      const now = Date.now();
      for (const [k, v] of parts) if (now - v.t > PART_TTL_MS) parts.delete(k);
      if (!Number.isInteger(d.n) || d.n < 1 || d.n > 64 || !Number.isInteger(d.i) || d.i < 0 || d.i >= d.n) return;
      let p = parts.get(d.c);
      if (!p) { p = { n: d.n, got: new Array(d.n), k: 0, t: now }; parts.set(d.c, p); }
      if (p.got[d.i] === undefined) { p.got[d.i] = String(d.s || ''); p.k++; }
      if (p.k < p.n) return;
      parts.delete(d.c);
      d = p.got.join('');
    } else d = d && d.j;
    try { onMsg(JSON.parse(d), via); } catch (e) {}
  }

  const ready = (async () => {
    const L = await lobby();
    if (!L || closed) { onStatus('offline'); return null; }
    let r = L;
    try { r = await L.join('zp-' + roomKey.toLowerCase()); } catch (e) { r = L; }
    if (closed) return null;
    offs.push(r.on(TOPIC, m => handle(m, 'relay'), () => onStatus('offline')));
    offs.push(r.on(TRUST_TOPIC, m => handle(m, 'admin')));
    offs.push(r.onConnection(c => onStatus(c ? 'online' : 'connecting'), () => onStatus('offline')));
    return r;
  })();

  /** يرسل رسالة الناقل كما هي. يرجع false لو ما انرسلت. */
  async function send(msg) {
    const r = await ready;
    if (!r || closed) return false;
    const topic = msg.type === 'trust' ? TRUST_TOPIC : TOPIC;
    const j = JSON.stringify(msg);
    try {
      if (bytes(j) <= 3000) {
        // اللي مو مشرف (مثلًا شخص شاركته الصفحة وفتح الشركة على جهازه) ما يقدر يرسل على قناة المشرفين:
        // نرسلها على القناة العادية، وتوصل للجوال كرسالة عادية فيطلب منه يقارن رمز الشركة.
        try { await r.emit(topic, { j }); } catch (e) { if (topic === TRUST_TOPIC && e?.code === 'not_permitted') await r.emit(TOPIC, { j }); else throw e; }
      }
      else {
        const c = randomB64(6), n = Math.ceil(j.length / PART_CHARS);
        for (let i = 0; i < n; i++) await r.emit(topic, { c, i, n, s: j.slice(i * PART_CHARS, (i + 1) * PART_CHARS) });
      }
      return true;
    } catch (e) { return false; }
  }

  return { send, close() { closed = true; offs.forEach(f => { try { f(); } catch (e) {} }); } };
}
