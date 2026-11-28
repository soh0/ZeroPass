# اختبار "التجربة على جهازين" داخل claude.ai، بمحاكاة الغرفة الحيّة (capability: room)
# --------------------------------------------------------------------------------
# claude.ai تعطي الصفحة window.claude.use('room'). هنا نزرع نسخة مقلّدة منها قبل تحميل الصفحة،
# تنقل الرسائل بين المتصفحات عبر مُرحّل خادم التطوير، وتطبّق نفس قيود المنصة:
#   • 4 كيلوبايت حد للرسالة   • قناة 'zpt' للمشرفين فقط (غير المشرف يترفض: not_permitted)
# اللابتوب مشرف (صاحب العرض)، والجوال مشارك عادي، عشان نتأكد إن الثقة تجي من قناة المشرفين.
# يحتاج: npm run dev
import os, time, json
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
NAME = 'خالد سعد العمري'
MOCK = '''(() => {
  const ADMIN = %s, ME = Math.random().toString(36).slice(2);
  const L = {}; window.__zpSent = [];
  const room = name => ({
    name,
    async emit(topic, data) {
      const body = JSON.stringify(data);
      if (new TextEncoder().encode(body).length > 4096) throw { code: 'invalid_argument', message: 'over 4 KiB' };
      if (topic === 'zpt' && !ADMIN) throw { code: 'not_permitted', message: 'admin only' };
      window.__zpSent.push({ topic, bytes: body.length, part: !!data.c });
      await fetch('/api/relay/MOCKRM', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: Math.random().toString(36).slice(2, 14), type: 'room', data: { name, topic, data, peer: ME } }) });
    },
    on(topic, fn) { (L[name + '|' + topic] ||= []).push(fn); return () => {}; },
    onConnection(fn) { setTimeout(() => fn(true), 30); return () => {}; },
    presence: async () => {}, peers: () => [], onPeers: () => () => {}, connected: () => true, leave: async () => {}
  });
  const lobby = room('lobby'); lobby.join = async n => room(n);
  let cursor = null;
  (async function poll() {
    try {
      const r = await fetch('/api/relay/MOCKRM' + (cursor ? '?after=' + encodeURIComponent(cursor) : ''), { cache: 'no-store' });
      const j = await r.json(); cursor = j.cursor;
      for (const m of j.msgs) { const d = m.data; (L[d.name + '|' + d.topic] || []).forEach(f => f({ topic: d.topic, data: d.data, peer: d.peer, sameTab: d.peer === ME, isMe: d.peer === ME, by: null, kind: 'viewer', guest: false })); }
    } catch (e) {}
    setTimeout(poll, 250);
  })();
  window.claude = Object.freeze({ use: async n => (n === 'room' ? lobby : null) });
})();'''


def step(n, msg): print(f'{n:>2}', msg)


with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    def page(admin, **kw):
        ctx = b.new_context(reduced_motion='reduce', **kw)
        ctx.add_init_script(MOCK % ('true' if admin else 'false'))
        pg = ctx.new_page(); pg.set_default_timeout(20000)
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        return pg
    lap = page(True, viewport={'width': 1440, 'height': 900})
    phone = page(False, viewport={'width': 390, 'height': 844})

    # 1) الصفحة الرئيسية داخل claude.ai تعرض "جرّبه على جهازين"
    lap.goto(U + '#/'); lap.wait_for_selector('.h-try')
    lap.click('.h-try a[href="#/lab"]')
    lap.wait_for_selector('[data-net]:has-text("الغرفة متصلة")')
    lap.wait_for_selector('[data-pane="gate"] >> text=قرّب رمزك من الكاميرا')
    step(1, 'laptop: company + gate on one page; gate registered; room online')

    # 2) الجوال: نفس الرابط ← محفظة الزائر (بدون رمز غرفة وبدون بصمة في الرابط)
    phone.goto(U + '#/'); phone.click('.h-try a[href="#/wallet"]')
    phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', 'خالد سعد العمري')
    code = phone.inner_text('.nf-code').strip(); phone.click(f'.nf-num:has-text("{code}")')
    phone.wait_for_selector('.w-code')
    step(2, 'phone joined the default room with no code to type')

    # 3) الطلب (أكبر من 4 كيلوبايت، فينقسم أجزاء) يوصل للشركة ويتقبل
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]')
    phone.click('.nm-opts label:nth-child(1)'); phone.click('[data-a="send"]')
    assert not phone.query_selector('text=ما قدرنا نتأكد'), 'wallet must trust the company via the admin channel'
    lap.wait_for_selector('[data-pane="portal"] .req.new .req-h'); lap.click('[data-pane="portal"] .req.new .req-h'); lap.wait_for_timeout(900)
    lap.click('[data-pane="portal"] .decide [type="submit"]')
    phone.wait_for_selector('.w-passview .pass')
    sent = phone.evaluate('() => window.__zpSent')
    assert any(x['part'] for x in sent), 'large request should be split into parts'
    assert not any(x['topic'] == 'zpt' for x in sent), 'a non-admin page never sends on the admin channel'
    step(3, f'request sent in parts ({sum(1 for x in sent if x["part"])} parts), approved, pass arrived')

    # 4) البوابة على اللابتوب: الحارس يشوف الاسم ويأكد
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    if lap.query_selector('.l-tabs button[data-v="gate"]') and lap.is_visible('.l-tabs'): lap.click('.l-tabs button[data-v="gate"]')
    lap.wait_for_selector('[data-pane="gate"] .g-match'); assert NAME in lap.inner_text('[data-pane="gate"] .g-name')
    lap.click('[data-pane="gate"] [data-a="decide"][data-o="admit"]'); lap.wait_for_selector('[data-pane="gate"] >> text=تفضّل بالدخول')
    step(4, 'gate matched the name and admitted the visitor')

    lap.screenshot(path='test-results/lab-room.png')
    print('ERRORS:', errs)
    assert not errs
    b.close()
