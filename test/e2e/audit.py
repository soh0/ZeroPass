# تدقيق الأداء والتنقّل بين المراحل (يُشغَّل يدويًا عند أي تعديل كبير)
# --------------------------------------------------------------------------------
# يقيس في المتصفح:
#   • المهام الطويلة (> 50 ملي ثانية) وإزاحة التخطيط (CLS) لكل صفحة
#   • المؤقتات و BroadcastChannel المفتوحة بعد التنقّل بين الصفحات (تسرّب = تزيد مع كل جولة)
#   • معدل طلبات المُرحّل وهو خامل
#   • ضياع الكتابة: نص يكتبه المستخدم ثم يوصل حدث من جهاز ثاني
#   • الضغط المتكرر بسرعة (زر التالي، "قرّب من البوابة"، "دخل")
# يطبع تقرير، ويرجع خطأ لو فيه مشكلة واضحة.
# يحتاج: npm run dev
import os, json, time
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
INSTR = r'''(() => {
  const A = window.__audit = { intervals: new Set(), timeouts: new Set(), bcOpen: 0, mq: 0, longTasks: [], cls: 0, relayGets: 0 };
  const mqa = MediaQueryList.prototype.addEventListener, mqr = MediaQueryList.prototype.removeEventListener;
  MediaQueryList.prototype.addEventListener = function (...a) { A.mq++; return mqa.apply(this, a); };
  MediaQueryList.prototype.removeEventListener = function (...a) { A.mq--; return mqr.apply(this, a); };
  const si = window.setInterval, ci = window.clearInterval, st = window.setTimeout, ct = window.clearTimeout;
  window.setInterval = function (f, ms, ...a) { const id = si.call(window, f, ms, ...a); A.intervals.add(id); return id; };
  window.clearInterval = function (id) { A.intervals.delete(id); return ci.call(window, id); };
  window.setTimeout = function (f, ms, ...a) { const id = st.call(window, function () { A.timeouts.delete(id); return typeof f === 'function' ? f.apply(this, arguments) : undefined; }, ms, ...a); A.timeouts.add(id); return id; };
  window.clearTimeout = function (id) { A.timeouts.delete(id); return ct.call(window, id); };
  const BC = window.BroadcastChannel;
  if (BC) window.BroadcastChannel = class extends BC { constructor(n) { super(n); A.bcOpen++; this.__open = true; } close() { if (this.__open) { A.bcOpen--; this.__open = false; } return super.close(); } };
  const f = window.fetch;
  window.fetch = function (u, o) { if (String(u).includes('/api/relay/') && (!o || !o.method || o.method === 'GET')) A.relayGets++; return f.apply(this, arguments); };
  try {
    new PerformanceObserver(l => l.getEntries().forEach(e => A.longTasks.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver(l => l.getEntries().forEach(e => { if (!e.hadRecentInput) A.cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
  } catch (e) {}
})();'''

report, problems = [], []
def note(k, v): report.append((k, v)); print(f'  {k}: {v}')
def problem(msg): problems.append(msg); print('  !!', msg)
def audit(pg): return pg.evaluate('() => ({ iv: __audit.intervals.size, bc: __audit.bcOpen, mq: __audit.mq, lt: __audit.longTasks.slice(), cls: +__audit.cls.toFixed(3), gets: __audit.relayGets, dom: document.getElementsByTagName("*").length })')

with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    def ctx(**kw):
        c = b.new_context(reduced_motion='reduce', **kw); c.add_init_script(INSTR)
        c.on('page', lambda pg: (pg.on('pageerror', lambda e: errs.append(str(e))), pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)))
        return c

    print('1) كل صفحة: المهام الطويلة وإزاحة التخطيط')
    c = ctx(viewport={'width': 1366, 'height': 860}); pg = c.new_page(); pg.set_default_timeout(20000)
    for route in ['', 'wallet', 'portal?room=AUDT1', 'gate?room=AUDT1', 'present?room=AUDT1', 'lab?room=AUDT1', 'tour']:
        pg.goto(U + '#/' + route); pg.reload(); pg.wait_for_timeout(2500)
        a = audit(pg)
        note(route or 'home', f"long tasks {a['lt']}  CLS {a['cls']}  DOM {a['dom']}")
        if a['cls'] > 0.1: problem(f'{route or "home"}: layout shift {a["cls"]}')
        if any(t > 200 for t in a['lt']): problem(f'{route or "home"}: long task {max(a["lt"])} ms')

    print('2) التنقّل بين الصفحات 3 مرات: هل المؤقتات والقنوات ترجع لنفس العدد؟')
    pg.goto(U + '#/'); pg.reload(); pg.wait_for_timeout(1200)
    base = audit(pg)
    snaps = []
    for _ in range(3):
        for route in ['wallet', 'portal?room=AUDT2', 'gate?room=AUDT2', 'present?room=AUDT2', 'lab?room=AUDT2', 'tour', '']:
            pg.evaluate(f'() => location.hash = "#/{route}"'); pg.wait_for_timeout(1300)
        pg.wait_for_timeout(1500); snaps.append(audit(pg))
    note('home before', f"intervals {base['iv']}  channels {base['bc']}  media listeners {base['mq']}")
    for i, s in enumerate(snaps): note(f'home after round {i + 1}', f"intervals {s['iv']}  channels {s['bc']}  media listeners {s['mq']}")
    if snaps[-1]['iv'] > base['iv'] or snaps[-1]['bc'] > base['bc'] or snaps[-1]['mq'] > base['mq']: problem(f"leak after navigation: intervals {base['iv']}→{snaps[-1]['iv']}, channels {base['bc']}→{snaps[-1]['bc']}, media listeners {base['mq']}→{snaps[-1]['mq']}")
    g0 = pg.evaluate('() => __audit.relayGets'); pg.wait_for_timeout(5000); g1 = pg.evaluate('() => __audit.relayGets')
    note('relay polls on home (5 s)', g1 - g0)
    if g1 - g0 > 0: problem(f'home keeps polling the relay after leaving room pages ({g1 - g0} in 5 s)')

    print('3) معدل طلبات المُرحّل وهو خامل (10 ثوان)')
    for route, label in [('lab?room=AUDT3', 'lab (company+gate)'), ('present?room=AUDT3', 'presenter')]:
        q = c.new_page(); q.goto(U + '#/' + route); q.wait_for_timeout(3000)
        a0 = q.evaluate('() => __audit.relayGets'); q.wait_for_timeout(10000); a1 = q.evaluate('() => __audit.relayGets')
        note(label, f'{a1 - a0} GET in 10 s'); q.close()
        if a1 - a0 > 25: problem(f'{label}: {a1 - a0} relay polls in 10 s')

    print('4) ضياع الكتابة: الموظف يكتب في نموذج الدعوة، ويوصل طلب من جهاز ثاني')
    room = 'AUDT4'
    lap = ctx(viewport={'width': 1280, 'height': 860}); portal = lap.new_page(); portal.set_default_timeout(20000)
    portal.goto(U + f'#/portal?room={room}'); portal.wait_for_timeout(1500)
    portal.click('[data-to="invite"]'); join = portal.get_attribute('[data-join]', 'href')
    ph = ctx(viewport={'width': 390, 'height': 844}); phone = ph.new_page(); phone.set_default_timeout(20000)
    phone.goto(join); phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', 'نورة علي الشهري'); phone.click(f'.nf-num:has-text("{phone.inner_text(".nf-code").strip()}")'); phone.wait_for_selector('.w-code')
    portal.fill('#wcode', 'ZP-AB'); portal.focus('#wcode'); portal.keyboard.press('End')
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]'); phone.wait_for_selector('[data-a="send"]:not([disabled])'); phone.click('[data-a="send"]')
    portal.wait_for_timeout(4000)
    kept = portal.input_value('#wcode')
    focused = portal.evaluate('() => document.activeElement && document.activeElement.id === "wcode"')
    note('invite field after an incoming request', repr(kept) + ('  (focus kept)' if focused else '  (focus lost)'))
    if kept != 'ZP-AB': problem('portal: text typed in the invite form is wiped when a request arrives')
    elif not focused: problem('portal: focus jumps out of the invite field when a request arrives')
    # بعد ما يطلع من الحقل، الشاشة لازم تتحدث بالطلب الجديد
    portal.click('.p-h h1'); portal.wait_for_timeout(600)
    badge = portal.inner_text('.p-nav .count') if portal.query_selector('.p-nav .count') else ''
    note('inbox badge after leaving the field', repr(badge))
    if not badge.strip(): problem('portal: the deferred update never happens after leaving the field')

    print('5) ضياع الكتابة في المحفظة: رمز الغرفة أثناء التحديث الدوري (60 ث، مسرّعة هنا)')
    fast = b.new_context(viewport={'width': 390, 'height': 844}); fast.add_init_script(INSTR)
    fast.add_init_script('(() => { const si = window.setInterval; window.setInterval = (f, ms, ...a) => si(f, ms === 60000 ? 1200 : ms, ...a); })();')
    w = fast.new_page(); w.set_default_timeout(20000)
    w.goto(U + '#/wallet'); w.click('[data-a="introSkip"]'); w.click('[data-a="introNext"]')
    w.fill('[name="fullName"]', 'Audit Person'); w.click(f'.nf-num:has-text("{w.inner_text(".nf-code").strip()}")')
    w.wait_for_selector('[name="roomcode"]'); w.fill('[name="roomcode"]', 'AB12'); w.focus('[name="roomcode"]')
    w.wait_for_timeout(3000)
    kept = w.input_value('[name="roomcode"]'); focused = w.evaluate('() => document.activeElement?.name === "roomcode"')
    note('wallet room code after periodic refresh', repr(kept) + ('  (focus kept)' if focused else '  (focus lost)'))
    if kept != 'AB12' or not focused: problem('wallet: the periodic home refresh wipes what the visitor is typing')

    print('6) الضغط المتكرر بسرعة')
    t = lap.new_page(); t.set_default_timeout(20000); t.goto(U + '#/tour'); t.wait_for_timeout(1500)
    t.click('[data-a="restart"]'); t.wait_for_timeout(1200)
    for _ in range(8): t.click('[data-a="next"]', force=True); t.wait_for_timeout(60)
    t.wait_for_timeout(6000)
    st = t.inner_text('.t-steps li.on').strip().replace('\n', ' ')
    note('tour after 8 rapid "next"', st)
    busy = t.evaluate('() => { const b = document.querySelector(\'[data-a="next"]\'); return b ? b.disabled : null; }')
    t.click('[data-a="next"]', force=True); t.wait_for_timeout(150)
    busy = t.evaluate('() => document.querySelector(\'[data-a="next"]\').disabled')
    note('next button disabled while a step runs', busy)
    if not busy: problem('tour: no busy state on "next" while a step runs (clicks are silently dropped)')

    print('\nErrors:', errs)
    if errs: problem(f'{len(errs)} console/page errors')
    print('\nPROBLEMS:' if problems else '\nNo problems found.')
    for x in problems: print(' -', x)
    b.close()
