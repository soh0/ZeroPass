# اختبار وضع المقدّم كما يستخدمه صاحب العرض أمام جمهور:
# لابتوب (المقدّم + بوابة الشركة + جهاز البوابة في نفس المتصفح) وجوال حاضر على جهاز ثاني عبر المُرحّل.
# يحتاج: pip install playwright && playwright install chromium
# والخادم شغّال: npm run dev   (أو ZP_URL=https://… لنسخة منشورة، أو netlify serve)
import os, time
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
NAME = 'خالد سعد العمري'
os.makedirs('test-results', exist_ok=True)
relay = []  # كل ما يمر على المُرحّل


def wait_js(pg, expr, timeout=15000):
    """مثل wait_for_function لكن بدون eval داخل الصفحة، عشان يشتغل مع سياسة CSP على النسخة المنشورة."""
    end = time.time() + timeout / 1000
    while time.time() < end:
        try:
            if pg.evaluate('() => !!(' + expr + ')'): return
        except Exception: pass
        pg.wait_for_timeout(150)
    raise TimeoutError('wait_js: ' + expr)


def watch(pg, name, errs):
    pg.set_default_timeout(15000)
    pg.on('pageerror', lambda e: errs.append(f'{name} PAGEERR {e}'))
    pg.on('console', lambda m: errs.append(f'{name}: {m.text}') if m.type == 'error' else None)
    pg.on('request', lambda r: relay.append(r.post_data or '') if '/api/relay/' in r.url and r.method == 'POST' else None)


def step(n, msg): print(f'{n:>2}', msg)


with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    lap = b.new_context(viewport={'width': 1280, 'height': 860}, reduced_motion='reduce', permissions=['clipboard-read', 'clipboard-write'])
    pr = lap.new_page(); watch(pr, 'present', errs)

    # 1) المقدّم: المُرحّل متصل
    pr.goto(U + '#/present'); pr.wait_for_selector('[data-net]:has-text("متصل")')
    step(1, 'presenter page: relay online')

    # 2) زر "افتح جهاز البوابة" قبل بوابة الشركة: رسالة واضحة بدل بوابة غير مسجّلة
    pr.click('[data-a="gate"]'); pr.wait_for_selector('.toast:has-text("افتح بوابة الشركة أول")', timeout=6000)
    step(2, 'gate before portal: clear instruction instead of a dead end')

    # 3) بوابة الشركة من الزر الأخضر، ورمز الانضمام صار يحمل بصمة الشركة
    with lap.expect_page() as pp: pr.click('a.btn.primary[target=_blank]')
    portal = pp.value; watch(portal, 'portal', errs)
    pr.wait_for_selector('b[data-cocode]')
    step(3, 'portal opened; join code carries the company fingerprint')

    # 4) جهاز البوابة بضغطة وحدة: يتسجل تلقائيًا، والسر ما يمر على المُرحّل
    with lap.expect_page() as gp: pr.click('[data-a="gate"]')
    gate = gp.value; watch(gate, 'gate', errs)
    gate.wait_for_selector('text=قرّب رمزك من الكاميرا')
    assert 'pair=' not in gate.url
    assert not any('pair-ask' in x or 'pair-link' in x for x in relay), 'pairing secret must never cross the relay'
    step(4, 'gate opened already registered; secret stayed on this laptop')

    # 5) جوال حاضر على جهاز ثاني ينضم برابط الانضمام
    pr.click('[data-a="copy"]'); join = pr.evaluate('() => navigator.clipboard.readText()')
    assert 'ck=' in join and 'room=' in join
    phone = b.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce').new_page(); watch(phone, 'phone', errs)
    phone.goto(join)
    phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', 'خالد سعد العمري')
    code = phone.inner_text('.nf-code').strip(); phone.click(f'.nf-num:has-text("{code}")')
    phone.wait_for_selector('.w-code')
    wait_js(pr, "/[1-9١-٩]/.test(document.querySelector('[data-count]').textContent)")
    step(5, 'audience phone joined from another device; presenter counts it')

    # 6) الحاضر يطلب تصريح، والمقدّم يقبله
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]')
    phone.click('.nm-opts label:nth-child(1)'); phone.click('[data-a="send"]')
    portal.click('[data-to="inbox"]'); portal.wait_for_selector('.req.new .req-h'); portal.click('.req.new .req-h'); portal.wait_for_timeout(900)
    portal.click('.decide [type="submit"]')
    phone.wait_for_selector('.w-passview .pass')
    step(6, 'request sent over the relay, approved, pass arrived on the phone')

    # 7) الجوال يعرض رمزه للبوابة، والحارس يطابق ويأكد
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    gate.wait_for_selector('.g-match'); assert NAME in gate.inner_text('.g-name')
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')
    portal.click('[data-to="dash"]')
    wait_js(portal, "document.querySelector('.kpi.hero b').textContent.trim()==='1'")
    step(7, 'gate matched the name; guard admitted; dashboard shows 1 inside')

    # 8) زر غش من المقدّم: نفس الرمز مرة ثانية يُرفض
    gate.click('[data-a="dismiss"]'); phone.click('[data-a="tap"]')
    gate.wait_for_selector('.g-result h1:has-text("الدخول مرفوض")')
    step(8, 'second scan without exit refused')

    assert not any(NAME in x for x in relay), 'visitor name must not cross the relay in clear'
    print(f'{len(relay)} relay messages; name never in clear; ERRORS:', errs)
    assert not errs
    b.close()
