# اختبار التحمّل: ظروف صعبة على الأجهزة المتعددة
# --------------------------------------------------------------------------------
# كل سيناريو مستقل، ويطبع "ok" أو "FAIL: السبب". في النهاية يرجع خطأ لو فشل أي واحد.
#   A  شبكة متقطعة: 30% من طلبات المُرحّل تفشل
#   B  شبكة بطيئة مثل 3G: تأخير 600 ملي ثانية لكل طلب
#   C  الجوال انقفل وقت ما الشركة قبلت الطلب (رجع بعد 40 ثانية)
#   D  إعادة تحميل البوابة وهي تنتظر قرار الحارس
#   E  خمس جوالات مع بعض، ومسح متزامن عند نفس البوابة
#   F  التخزين ممنوع (IndexedDB يرمي خطأ)
#   G  تغيير اللغة في نص الخطوات
#   H  الجوال بدون إنترنت وقت الإرسال، ثم يرجع
#   I  شاشات صغيرة وأفقية: ما فيه تمرير أفقي
#   J  البوابة فتحت بعد لمسة قديمة: ما تطلع "مرفوض" بدون سبب
# يحتاج: npm run dev   (أو ZP_URL=…)
import os, sys, time, random, re, traceback
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
ONLY = set(sys.argv[1:])
results = []


def run(key, title, fn, b):
    if ONLY and key not in ONLY: return
    print(f'{key}) {title}')
    try:
        fn(b); results.append((key, 'ok')); print('   ok')
    except AssertionError as e:
        results.append((key, f'FAIL: {e}')); print('   FAIL:', e)
    except Exception as e:
        where = [f'{f.name}:{f.lineno} {f.line}' for f in traceback.extract_tb(e.__traceback__) if f.filename.endswith('stress.py')][-1:]
        wait = [l.strip() for l in str(e).splitlines() if 'waiting for' in l][:1]
        msg = f'{type(e).__name__} at {where} {wait}'
        results.append((key, 'FAIL: ' + msg)); print('   FAIL:', msg)


def ctx(b, phone=False, **kw):
    vp = {'width': 390, 'height': 844} if phone else {'width': 1280, 'height': 860}
    c = b.new_context(viewport=vp, reduced_motion='reduce', **kw)
    c.errs = []
    c.on('page', lambda pg: (pg.set_default_timeout(20000), pg.on('pageerror', lambda e: c.errs.append(str(e)))))
    return c


def room(): return 'ST' + ''.join(random.choice('ABCDEFGHJKMNPQRSTUVWXYZ23456789') for _ in range(4))


def setup_company(b, rm, **kw):
    """لابتوب: بوابة الشركة + جهاز بوابة مسجّل، في متصفح واحد."""
    c = ctx(b, **kw)
    portal = c.new_page(); portal.goto(U + f'#/portal?room={rm}')
    portal.click('[data-to="gates"]'); portal.click('[data-form="pair"] [type="submit"]')
    pair = portal.get_attribute('[data-pairlink]', 'href')
    gate = c.new_page(); gate.goto(pair + '&demo=1'); gate.wait_for_selector('text=قرّب رمزك من الكاميرا')
    portal.click('[data-to="invite"]'); join = portal.get_attribute('[data-join]', 'href')
    return c, portal, gate, join


def onboard(pg, join, name):
    pg.goto(join); pg.click('[data-a="introSkip"]'); pg.click('[data-a="introNext"]')
    pg.fill('[name="fullName"]', name); pg.click(f'.nf-num:has-text("{pg.inner_text(".nf-code").strip()}")')
    pg.wait_for_selector('.w-code')


def request(pg):
    pg.click('[data-a="newRequest"]'); pg.click('[data-a="toConsent"]')
    pg.wait_for_selector('[data-a="send"]:not([disabled])'); pg.click('.nm-opts label:nth-child(1)'); pg.click('[data-a="send"]')


def approve_latest(portal):
    portal.click('[data-to="inbox"]'); portal.wait_for_selector('.req.new .req-h')
    portal.click('.req.new .req-h'); portal.wait_for_timeout(700); portal.click('.decide [type="submit"]')


def scan_and_admit(phone, gate, name):
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    gate.wait_for_selector('.g-match'); assert name in gate.inner_text('.g-name'), 'gate shows another name: ' + gate.inner_text('.g-name')
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')


def full_flow(b, rm, name, phone_kw=None, lap_kw=None, route_fn=None):
    c, portal, gate, join = setup_company(b, rm, **(lap_kw or {}))
    pc = ctx(b, phone=True, **(phone_kw or {})); phone = pc.new_page()
    if route_fn: route_fn(c); route_fn(pc)
    onboard(phone, join, name); request(phone); approve_latest(portal)
    phone.wait_for_selector('.w-passview .pass', timeout=40000)
    scan_and_admit(phone, gate, name)
    errs = c.errs + pc.errs
    assert not errs, f'page errors: {errs[:3]}'
    c.close(); pc.close()


def lossy(b):
    rnd = random.Random(7)
    def route(c): c.route('**/api/relay/**', lambda r: r.abort() if rnd.random() < 0.3 else r.continue_())
    full_flow(b, room(), 'لينا سعد الدوسري', route_fn=route)


def slow(b):
    # تأخير حقيقي على مستوى الشبكة (مثل 3G): 600 ملي ثانية لكل طلب، وسرعة 750 كيلوبت
    cond = {'offline': False, 'latency': 600, 'downloadThroughput': 750 * 128, 'uploadThroughput': 250 * 128}
    def route(c):
        for pg in c.pages: c.new_cdp_session(pg).send('Network.emulateNetworkConditions', cond)
        c.on('page', lambda pg: c.new_cdp_session(pg).send('Network.emulateNetworkConditions', cond))
    full_flow(b, room(), 'ماجد فهد الحربي', route_fn=route)


def phone_away(b):
    rm = room(); name = 'هند عبدالله السبيعي'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); phone = pc.new_page()
    onboard(phone, join, name); request(phone)
    portal.click('[data-to="inbox"]'); portal.wait_for_selector('.req.new .req-h')
    url = phone.url; phone.close()                       # الجوال انقفل (iOS يقتل الصفحة بالخلفية)
    approve_latest(portal); portal.wait_for_timeout(40000)  # الشركة قبلت، ومرّت 40 ثانية
    phone = pc.new_page(); phone.goto(url)
    phone.wait_for_selector('.w-passes .pass, .w-passview .pass', timeout=25000)
    c.close(); pc.close()


def gate_reload(b):
    rm = room(); name = 'سلطان ناصر المطيري'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); phone = pc.new_page()
    onboard(phone, join, name); request(phone); approve_latest(portal); phone.wait_for_selector('.w-passview .pass')
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]'); gate.wait_for_selector('.g-match')
    gate.reload(); gate.wait_for_selector('text=قرّب رمزك من الكاميرا')  # البوابة رجعت تنتظر، مو مسجّلة من جديد
    phone.click('[data-a="tap"]')
    try: gate.wait_for_selector('.g-match')
    except Exception:
        raise AssertionError('after reload the gate shows: ' + gate.inner_text('.g-main')[:200].replace('\n', ' | '))
    assert name in gate.inner_text('.g-name')
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')
    assert not (c.errs + pc.errs), (c.errs + pc.errs)[:3]
    c.close(); pc.close()


def crowd(b):
    rm = room(); names = ['أحمد علي القرني', 'منيرة سالم الشمري', 'فيصل خالد الغامدي', 'ريما فهد العنزي', 'تركي سعود الزهراني']
    c, portal, gate, join = setup_company(b, rm)
    phones = []
    for n in names:
        pc = ctx(b, phone=True); pg = pc.new_page(); onboard(pg, join, n); phones.append((pc, pg, n))
    for _, pg, _ in phones: request(pg)
    portal.click('[data-to="inbox"]'); portal.wait_for_function('() => document.querySelectorAll(".req.new").length >= 5', timeout=30000)
    portal.click('[data-a="approveAll"]')
    for _, pg, _ in phones: pg.wait_for_selector('.w-passview .pass', timeout=30000)
    # اثنين يمسحون مع بعض: الحارس لازم يشوف واحد واضح، والثاني ما يضيع
    a, b2 = phones[0], phones[1]
    for _, pg, _ in (a, b2): pg.click('[data-a="showQR"]'); pg.wait_for_selector('.qrbox svg')
    a[1].click('[data-a="tap"]'); b2[1].click('[data-a="tap"]')
    gate.wait_for_selector('.g-match'); first = gate.inner_text('.g-name').strip()
    gate.wait_for_timeout(2500); still = gate.inner_text('.g-name').strip() if gate.query_selector('.g-name') else ''
    assert still == first, f'the match screen switched from {first} to {still} while the guard was deciding'
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')
    gate.click('[data-a="dismiss"]')
    other = b2 if first == a[2] else a
    gate.wait_for_timeout(1500)
    if not gate.query_selector('.g-match'):
        other[1].click('[data-a="tap"]')
    gate.wait_for_selector('.g-match'); assert other[2] in gate.inner_text('.g-name'), 'second visitor lost'
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')
    portal.click('[data-to="dash"]'); portal.wait_for_function('() => document.querySelector(".kpi.hero b").textContent.trim() === "2"', timeout=15000)
    errs = c.errs + sum((pc.errs for pc, _, _ in phones), [])
    assert not errs, errs[:3]
    for pc, _, _ in phones: pc.close()
    c.close()


def no_storage(b):
    rm = room(); name = 'وليد ماجد البقمي'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); pc.add_init_script('Object.defineProperty(window, "indexedDB", { get() { throw new Error("blocked") } });')
    phone = pc.new_page(); onboard(phone, join, name); request(phone); approve_latest(portal)
    phone.wait_for_selector('.w-passview .pass'); scan_and_admit(phone, gate, name)
    assert not pc.errs, pc.errs[:3]
    c.close(); pc.close()


def lang_mid(b):
    rm = room(); name = 'Noura Ali Alharbi'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); phone = pc.new_page()
    onboard(phone, join, name)
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]'); phone.wait_for_selector('[data-a="send"]:not([disabled])')
    phone.click('[data-a="back"]'); phone.click('[data-a="back"]')          # الموافقة ← الطلب ← الرئيسية
    phone.click('[data-a="tab"][data-to="settings"]'); phone.click('[data-a="lang"]')
    assert phone.evaluate('() => document.documentElement.dir') == 'ltr', 'direction did not switch'
    phone.click('[data-a="tab"][data-to="home"]'); request(phone)
    portal.click('[data-a="lang"]') if portal.query_selector('.p-me [data-a="lang"]') else None
    approve_latest(portal); phone.wait_for_selector('.w-passview .pass')
    scan_and_admit(phone, gate, name)
    assert not (c.errs + pc.errs), (c.errs + pc.errs)[:3]
    c.close(); pc.close()


def offline_send(b):
    rm = room(); name = 'عبير سامي الجهني'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); phone = pc.new_page(); onboard(phone, join, name)
    phone.wait_for_timeout(1500)
    pc.set_offline(True)
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]'); phone.wait_for_selector('[data-a="send"]:not([disabled])'); phone.click('[data-a="send"]')
    phone.wait_for_selector('.consent .err:not(:empty)', timeout=25000)
    msg = phone.inner_text('.consent .err')
    pc.set_offline(False); phone.wait_for_timeout(2500)
    phone.click('[data-a="send"]')
    approve_latest(portal); phone.wait_for_selector('.w-passview .pass', timeout=30000)
    print('   offline message shown:', msg[:90])
    c.close(); pc.close()


def small_screens(b):
    bad = []
    for vp in [{'width': 320, 'height': 568}, {'width': 844, 'height': 390}, {'width': 768, 'height': 1024}]:
        c = b.new_context(viewport=vp); pg = c.new_page()
        for r in ['', 'wallet', 'portal?room=SMALL1', 'gate?room=SMALL1', 'present?room=SMALL1', 'lab?room=SMALL1', 'tour']:
            pg.goto(U + '#/' + r); pg.wait_for_timeout(1300)
            sw = pg.evaluate('() => document.documentElement.scrollWidth'); cw = pg.evaluate('() => document.documentElement.clientWidth')
            if sw > cw + 1:
                culprit = pg.evaluate('''() => { const W = document.documentElement.clientWidth; const out = [];
                  for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > W + 1 || r.left < -1)) out.push(el.tagName.toLowerCase() + '.' + [...el.classList].slice(0, 2).join('.') + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); }
                  return out.slice(0, 3); }''')
                bad.append(f"{vp['width']}x{vp['height']} {r or 'home'}: {sw}>{cw} {culprit}")
        c.close()
    assert not bad, '; '.join(bad)


def stale_tap(b):
    rm = room(); name = 'نوف بندر العتيبي'
    c, portal, gate, join = setup_company(b, rm)
    pc = ctx(b, phone=True); phone = pc.new_page()
    onboard(phone, join, name); request(phone); approve_latest(portal); phone.wait_for_selector('.w-passview .pass')
    url = gate.url; gate.close()                                  # البوابة مسكّرة
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    phone.wait_for_timeout(9000)
    gate = c.new_page(); gate.goto(url); gate.wait_for_selector('text=قرّب رمزك من الكاميرا')
    gate.wait_for_timeout(3000)
    assert not gate.query_selector('.g-result'), 'gate replayed an old tap: ' + gate.inner_text('.g-main')[:120].replace('\n', ' | ')
    phone.click('[data-a="tap"]'); gate.wait_for_selector('.g-match'); assert name in gate.inner_text('.g-name')
    c.close(); pc.close()


with sync_playwright() as p:
    b = p.chromium.launch()
    run('A', 'شبكة متقطعة (30% من طلبات المُرحّل تفشل)', lossy, b)
    run('B', 'شبكة بطيئة مثل 3G (تأخير 600 ملي ثانية)', slow, b)
    run('C', 'الجوال انقفل وقت القبول ورجع بعد 40 ث', phone_away, b)
    run('D', 'إعادة تحميل البوابة وقت المطابقة', gate_reload, b)
    run('E', 'خمس جوالات، ومسح متزامن', crowd, b)
    run('F', 'التخزين ممنوع', no_storage, b)
    run('G', 'تغيير اللغة في نص الخطوات', lang_mid, b)
    run('H', 'بدون إنترنت وقت الإرسال ثم يرجع', offline_send, b)
    run('I', 'شاشات صغيرة وأفقية', small_screens, b)
    run('J', 'البوابة فتحت بعد لمسة قديمة', stale_tap, b)
    b.close()

print('\nSUMMARY')
for k, r in results: print(' ', k, r)
sys.exit(1 if any(r != 'ok' for _, r in results) else 0)
