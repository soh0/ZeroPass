// ناقل رسائل في الذاكرة للاختبارات: نفس واجهة net/bus.js، والتوصيل غير متزامن مثل الشبكة.
// كل رسالة تمر على "المتنصّت" (tap) عشان نتأكد إن البيانات الحساسة ما تمر نص واضح.
export function createHub() {
  const members = new Set();
  const taps = [];
  let n = 0;
  return {
    tap(fn) { taps.push(fn); },
    bus({ role, id }) {
      const me = role + ':' + id;
      const handlers = new Map();
      const statusFns = new Set();
      let status = 'online';
      const self = {
        me, role, id,
        get status() { return status; },
        setStatus(s) { status = s; statusFns.forEach(f => f(s)); },
        async send(type, data, to = '*') {
          const msg = { id: 'm' + (++n), from: me, fromRole: role, to, type, data: JSON.parse(JSON.stringify(data)), ts: Date.now() };
          taps.forEach(f => f(msg));
          setTimeout(() => { for (const b of members) if (b !== self) b._deliver(msg); }, 0);
          return msg;
        },
        _deliver(msg) {
          if (status === 'offline') return;
          const to = msg.to || '*';
          if (to !== '*' && to !== role && to !== id && to !== me) return;
          for (const fn of handlers.get(msg.type) || []) fn(msg.data, { ...msg, via: 'relay' });
        },
        on(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); return () => {}; },
        onStatus(fn) { statusFns.add(fn); fn(status); return () => statusFns.delete(fn); },
        close() { members.delete(self); }
      };
      members.add(self);
      return self;
    }
  };
}
export const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 10)); }
  throw new Error('timeout waiting for condition');
};
