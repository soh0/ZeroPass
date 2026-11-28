# اختبار متصفح: ثلاثة أجهزة منفصلة عبر المُرحّل (جوال، لابتوب الشركة، تابلت الحارس)
# يحتاج: pip install playwright && playwright install chromium
# والخادم شغّال: npm run dev   (أو ZP_URL=https://… لنسخة منشورة)
import os, json, random
from playwright.sync_api import sync_playwright

def wait_js(pg, expr, timeout=15000):
    """مثل wait_for_function لكن بدون eval داخل الصفحة، عشان يشتغل مع سياسة CSP على النسخة المنشورة."""
    import time
    end = time.time() + timeout / 1000
    while time.time() < end:
        try:
            if pg.evaluate('() => !!(' + expr + ')'): return
        except Exception: pass
        pg.wait_for_timeout(150)
    raise TimeoutError('wait_js: ' + expr)


U = os.environ.get('ZP_URL', 'http://localhost:8787/')
ROOM = 'TEST' + random.choice('ABCDEFGH')
NAME = 'خالد سعد العمري'
out = 'test-results/'; os.makedirs(out, exist_ok=True)
relay_bodies = []

def watch(pg, name, errs):
    pg.on('console', lambda m: errs.append(f'{name}: {m.text}') if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append(f'{name} PAGEERR {e}'))
    # كل رسالة تمر على المُرحّل تنحفظ، عشان نتأكد إن الاسم ما يمر نص واضح
    pg.on('request', lambda r: relay_bodies.append(r.post_data or '') if '/api/relay/' in r.url and r.method == 'POST' else None)

def step(n, msg): print(f'{n:>2}', msg)

with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    phone = b.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce').new_page(); watch(phone, 'phone', errs)
    laptop = b.new_context(viewport={'width': 1280, 'height': 860}, reduced_motion='reduce').new_page(); watch(laptop, 'portal', errs)
    kiosk = b.new_context(viewport={'width': 1024, 'height': 768}, reduced_motion='reduce').new_page(); watch(kiosk, 'gate', errs)
    for pg in (phone, laptop, kiosk): pg.set_default_timeout(15000)

    # 1) تسجيل البوابة برمز من الأدمن
    laptop.goto(U + f'#/portal?room={ROOM}')
    laptop.click('[data-to="gates"]'); laptop.click('[data-form="pair"] [type="submit"]')
    pair = laptop.get_attribute('[data-pairlink]', 'href')
    kiosk.goto(pair + '&demo=1')
    kiosk.wait_for_selector('text=قرّب رمزك من الكاميرا')
    assert 'pair=' not in kiosk.url, 'pairing secret must be removed from the address bar'
    laptop.wait_for_selector('table.emps tbody tr')
    step(1, 'gate registered with a one-time code; secret removed from URL')

    # جهاز ما معه رمز: ما يصير بوابة
    stranger = b.new_context().new_page(); stranger.goto(U + f'#/gate?room={ROOM}')
    stranger.wait_for_selector('text=هذا الجهاز مو مسجّل كبوابة'); stranger.close()
    step(2, 'unregistered device is refused')

    # 3) المحفظة من رابط الانضمام (فيه بصمة الشركة)
    laptop.click('[data-to="invite"]')
    join = laptop.get_attribute('[data-join]', 'href')
    assert 'ck=' in join
    phone.goto(join)
    phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', 'خالد سعد العمري')
    code = phone.inner_text('.nf-code').strip()
    phone.click(f'.nf-num:has-text("{code}")')
    phone.wait_for_selector('.w-code'); wcode = phone.inner_text('.w-code').strip()
    step(3, f'wallet {wcode} joined with the company fingerprint')

    # 4) طلب بالاسم الأول فقط يرجع، ثم بالاسم الكامل يُقبل
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]')
    phone.click('.nm-opts label:nth-child(2)'); phone.click('[data-a="send"]')
    laptop.click('[data-to="inbox"]')
    laptop.wait_for_selector('.req-h'); laptop.click('.req-h'); laptop.wait_for_timeout(1200)
    assert 'الاسم الأول فقط' in laptop.inner_text('.req-b')
    laptop.click('[data-a="return"]'); phone.wait_for_selector('.w-req.returned')
    phone.click('.w-req [data-a="retry"]'); phone.wait_for_selector('.consent .note.bad'); phone.click('.nm-opts label:nth-child(1)'); phone.click('[data-a="send"]')
    wait_js(laptop, "document.querySelectorAll('.req').length>=2")
    laptop.click('.req.new .req-h'); laptop.wait_for_timeout(900)
    laptop.click('.decide [type="submit"]')
    phone.wait_for_selector('.w-passview .pass')
    step(4, 'request returned, resent, approved; pass arrived')

    # 5) المسح: شاشة المطابقة بالاسم، والدخول ينحسب فقط بعد تأكيد الحارس
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg')
    phone.click('[data-a="tap"]')
    kiosk.wait_for_selector('.g-match')
    assert NAME in kiosk.inner_text('.g-name')
    laptop.click('[data-to="dash"]'); laptop.wait_for_timeout(800)
    assert laptop.inner_text('.kpi.hero b').strip() in ('0', '٠'), 'scan alone must not count as inside'
    kiosk.screenshot(path=out + 'x-gate-match.png')
    kiosk.click('[data-a="decide"][data-o="admit"]')
    kiosk.wait_for_selector('text=تفضّل بالدخول')
    wait_js(laptop, "document.querySelector('.kpi.hero b').textContent.trim()==='1'")
    step(5, 'guard saw the name, confirmed; dashboard shows 1 inside')

    # 6) دخول ثاني قبل الخروج يُرفض مركزيًا
    kiosk.click('[data-a="dismiss"]'); phone.click('[data-a="tap"]')
    kiosk.wait_for_selector('.g-result h1:has-text("الدخول مرفوض")')
    assert 'مسجّل داخل' in kiosk.inner_text('.g-sub')
    step(6, 'second entry without exit refused (anti-passback)')

    # 7) الخروج
    kiosk.click('[data-a="dismiss"]'); kiosk.click('[data-a="mode"][data-m="out"]')
    phone.click('[data-a="tap"]'); kiosk.wait_for_selector('.g-match')
    kiosk.click('[data-a="decide"][data-o="admit"]'); kiosk.wait_for_selector('text=تم تسجيل الخروج')
    wait_js(laptop, "document.querySelector('.kpi.hero b').textContent.trim()==='0'")
    step(7, 'exit recorded; inside back to 0')

    # 8) عدم تطابق الهوية: التصريح يتعلّق والمحفظة تعرف
    kiosk.click('[data-a="dismiss"]'); kiosk.click('[data-a="mode"][data-m="in"]')
    phone.click('[data-a="tap"]'); kiosk.wait_for_selector('.g-match')
    kiosk.click('[data-a="decide"][data-o="mismatch"]'); kiosk.wait_for_selector('text=التصريح انعلّق')
    phone.wait_for_selector('.note.bad:has-text("معلّق")')
    step(8, 'ID mismatch suspended the pass; the wallet shows it')

    # 9) فك التعليق ثم الإلغاء: قائمة الإلغاء الجديدة توصل البوابة
    laptop.click('[data-a="unsuspend"]'); laptop.wait_for_timeout(600)
    laptop.click('[data-a="revoke"]'); kiosk.wait_for_timeout(3500)
    # شاشة النتيجة ترجع للانتظار لحالها بعد ثواني، فالضغط على "التالي" اختياري هنا
    try: kiosk.click('[data-a="dismiss"]', timeout=1500)
    except Exception: pass
    phone.wait_for_selector('.note.bad:has-text("ألغت")')
    step(9, 'unsuspended, then revoked; wallet shows revoked')
    laptop.screenshot(path=out + 'x-portal-dash.png', full_page=True)

    # 10) موظف بصلاحيات محدودة
    laptop.select_option('#actor', 'e2'); laptop.wait_for_timeout(300)
    tabs = laptop.inner_text('.p-nav')
    assert 'أجهزة البوابات' not in tabs
    laptop.click('[data-to="invite"]'); laptop.wait_for_timeout(300)
    assert laptop.is_disabled('input[name="zone"][value="ZS"]')
    laptop.fill('#wcode', wcode); laptop.click('[data-form="invite"] [type="submit"]')
    phone.click('[data-a="closeQR"]'); phone.click('[data-a="back"]')
    phone.wait_for_selector('.w-card.invite'); phone.click('[data-a="reviewInvite"]'); phone.click('[data-a="send"]')
    phone.wait_for_selector('.w-passview .pass')
    step(10, 'host Fahad: no gates page, no server room; invite accepted')

    # 11) سحب الموافقة والاحتفاظ
    laptop.select_option('#actor', 'e1'); laptop.wait_for_timeout(300)
    phone.click('[data-a="back"]'); phone.click('[data-to="receipts"]'); phone.click('[data-a="withdraw"] >> nth=0')
    phone.wait_for_selector('.note.ok', timeout=15000)
    laptop.click('[data-to="dash"]'); laptop.click('[data-a="travel"]'); laptop.wait_for_timeout(400)
    step(11, 'withdraw confirmed; names after 31 days: ' + str(laptop.inner_text('.passlist').count('اسم محذوف')) + ' deleted')

    # 12) الخصوصية على المُرحّل
    leaked = [x for x in relay_bodies if NAME in x or 'خالد' in x or 'fullName' in x]
    assert not leaked, 'visitor name crossed the relay in clear text'
    step(12, f'{len(relay_bodies)} relay messages checked: the visitor name never crossed in clear')

    print('ERRORS:', errs[:10])
    assert not [e for e in errs if 'PAGEERR' in e], errs
    b.close()
