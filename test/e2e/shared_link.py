# اختبار "الرابط انتشر": الجوال يفتح الموقع بدون رمز الانضمام (بدون غرفة وبدون بصمة الشركة)،
# ويكتب اسمه الحقيقي، وينضم بكتابة رمز الغرفة، ويتأكد من الشركة بمقارنة "رمز الشركة" مع الشاشة.
# هذا بالضبط اللي صار في التجربة الفعلية: المحفظة كانت توقف عند "ما تأكدنا من مفتاح الشركة".
# يحتاج: npm run dev   (أو ZP_URL=… لنسخة منشورة)
import os, time
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
NAME = 'سارة محمد القحطاني'
relay = []


def watch(pg, name, errs):
    pg.set_default_timeout(15000)
    pg.on('pageerror', lambda e: errs.append(f'{name} PAGEERR {e}'))
    pg.on('console', lambda m: errs.append(f'{name}: {m.text}') if m.type == 'error' else None)
    pg.on('request', lambda r: relay.append(r.post_data or '') if '/api/relay/' in r.url and r.method == 'POST' else None)


def step(n, msg): print(f'{n:>2}', msg)


with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    lap = b.new_context(viewport={'width': 1280, 'height': 860}, reduced_motion='reduce')
    pr = lap.new_page(); watch(pr, 'present', errs)
    pr.goto(U + '#/present'); pr.wait_for_selector('[data-net]:has-text("متصل")')
    with lap.expect_page() as pp: pr.click('a.btn.primary[target=_blank]')
    portal = pp.value; watch(portal, 'portal', errs)
    pr.wait_for_selector('b[data-cocode]')  # بوابة الشركة جاهزة ورمزها وصل للمقدّم
    with lap.expect_page() as gp: pr.click('[data-a="gate"]')
    gate = gp.value; watch(gate, 'gate', errs); gate.wait_for_selector('text=قرّب رمزك من الكاميرا')
    room = pr.inner_text('.room b:not([data-cocode])').strip()
    screen_code = portal.inner_text('[data-cocode] b').strip()
    assert screen_code == pr.inner_text('b[data-cocode]').strip(), 'presenter and portal show the same company code'
    step(1, f'laptop ready: room {room}, company code {screen_code}')

    # 2) الجوال يفتح الموقع العادي (بدون غرفة)، ويكتب اسمه، وما يقدر يكمل بدون اسم كامل
    phone = b.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce').new_page(); watch(phone, 'phone', errs)
    phone.goto(U + '#/wallet')
    phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    code = phone.inner_text('.nf-code').strip()
    phone.fill('[name="fullName"]', 'سارة'); phone.click(f'.nf-num:has-text("{code}")')
    phone.wait_for_selector('.w-nafath .err:has-text("الاسم الأول واسم العائلة")')
    phone.fill('[name="fullName"]', NAME); phone.click(f'.nf-num:has-text("{code}")')
    phone.wait_for_selector('.w-hello h1:has-text("سارة")')
    step(2, 'typed name required (one word refused); wallet greets the typed name')

    # 3) الانضمام بكتابة رمز الغرفة
    phone.fill('[name="roomcode"]', room.lower()); phone.click('[data-a="joinRoom"]')
    phone.wait_for_selector('.verify [data-vcode]')
    step(3, 'joined by typing the room code; company code shown for confirmation')

    # 4) قبل التأكيد ما يقدر يرسل. يقارن الرمز ويأكد
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]')
    assert phone.is_disabled('[data-a="send"]'), 'cannot send before confirming the company'
    assert phone.inner_text('.verify [data-vcode]').strip() == screen_code, 'the phone shows the same code as the company screen'
    assert NAME in phone.inner_text('.nm-opts')
    phone.click('[data-a="trustYes"]'); phone.wait_for_selector('[data-a="send"]:not([disabled])')
    step(4, 'send disabled until the code is confirmed; codes match; confirmed')

    # 5) الطلب بالاسم المكتوب، والقبول، والبوابة تعرض الاسم نفسه
    phone.click('.nm-opts label:nth-child(1)'); phone.click('[data-a="send"]')
    portal.click('[data-to="inbox"]'); portal.wait_for_selector('.req.new .req-h')
    assert NAME in portal.inner_text('.req.new .req-h')
    portal.click('.req.new .req-h'); portal.wait_for_timeout(900); portal.click('.decide [type="submit"]')
    phone.wait_for_selector('.w-passview .pass')
    phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    gate.wait_for_selector('.g-match'); assert NAME in gate.inner_text('.g-name')
    gate.click('[data-a="decide"][data-o="admit"]'); gate.wait_for_selector('text=تفضّل بالدخول')
    step(5, 'request with the typed name approved; guard sees the typed name; admitted')

    # 6) مفتاح مزيّف: جوال ثاني يرفض رمز مختلف
    other = b.new_context(viewport={'width': 390, 'height': 844}).new_page(); watch(other, 'other', errs)
    other.goto(U + f'#/wallet?room={room}')
    other.click('[data-a="introSkip"]'); other.click('[data-a="introNext"]')
    c2 = other.inner_text('.nf-code').strip(); other.fill('[name="fullName"]', 'Test Person'); other.click(f'.nf-num:has-text("{c2}")')
    other.wait_for_selector('.verify [data-vcode]'); other.click('[data-a="trustNo"]')
    other.wait_for_selector('.note.bad:has-text("لا ترسل بياناتك")')
    step(6, 'saying "different" blocks sending')

    assert not any(NAME in x for x in relay), 'the typed name never crosses the relay in clear'
    print('ERRORS:', errs)
    assert not errs
    b.close()
