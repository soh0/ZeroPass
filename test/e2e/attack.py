# هجمات من داخل غرفة العرض: أي أحد يعرف رمز الغرفة يقدر يرسل رسائل للمُرحّل.
# --------------------------------------------------------------------------------
# المهاجم هنا ما عنده أي مفتاح. يقرأ اللي يمر على المُرحّل (رموز المحافظ، أرقام الطلبات والتصاريح)
# ويرسل رسائل مزوّرة. كل هجوم لازم ينرفض بدون ما يتغير شي عند الضحية.
# يحتاج: npm run dev
import os, sys, json, random, time
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/')
RM = 'AT' + ''.join(random.choice('ABCDEFGHJKMNPQRSTUVWXYZ23456789') for _ in range(4))
NAME = 'دانة حمد الرشيد'
seen = []          # كل رسالة مرت على المُرحّل (اللي يشوفه المهاجم)
results = []


def check(key, title, ok, detail=''):
    results.append((key, ok)); print(f"{key}) {title}: {'blocked' if ok else 'VULNERABLE'} {detail}")


with sync_playwright() as p:
    b = p.chromium.launch()
    lap = b.new_context(viewport={'width': 1280, 'height': 860}, reduced_motion='reduce')
    portal = lap.new_page(); portal.set_default_timeout(20000); portal.goto(U + f'#/portal?room={RM}')
    portal.on('request', lambda r: seen.append(r.post_data) if '/api/relay/' in r.url and r.method == 'POST' and r.post_data else None)
    portal.click('[data-to="gates"]'); portal.click('[data-form="pair"] [type="submit"]')
    gate = lap.new_page(); gate.set_default_timeout(20000); gate.goto(portal.get_attribute('[data-pairlink]', 'href') + '&demo=1')
    gate.wait_for_selector('text=قرّب رمزك من الكاميرا')
    portal.click('[data-to="invite"]'); join = portal.get_attribute('[data-join]', 'href')
    pc = b.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce'); phone = pc.new_page(); phone.set_default_timeout(20000)
    phone.goto(join); phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', NAME); phone.click(f'.nf-num:has-text("{phone.inner_text(".nf-code").strip()}")'); phone.wait_for_selector('.w-code')
    wcode = phone.inner_text('.w-code').strip()
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]'); phone.wait_for_selector('[data-a="send"]:not([disabled])'); phone.click('[data-a="send"]')
    portal.click('[data-to="inbox"]'); portal.wait_for_selector('.req.new .req-h'); portal.click('.req.new .req-h'); portal.wait_for_timeout(700)
    portal.click('.decide [type="submit"]'); phone.wait_for_selector('.w-passview .pass')
    portal.wait_for_timeout(1500)

    # ما يعرفه المهاجم من الرسائل اللي مرت
    msgs = [json.loads(x) for x in seen]
    import base64
    b64j = lambda part: json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
    dec = next(m for m in msgs if m['type'] == 'decision')
    # الرسالة موقّعة، بس محتواها مقروء: المهاجم يعرف رقم الطلب والتصريح، وما يقدر يزوّر توقيع الشركة
    body = b64j(dec['data']['jws'].split('.')[1])['d'] if 'jws' in dec['data'] else dec['data']
    req_id = body.get('requestId')
    jti = b64j(body['pass'].split('.')[1]).get('jti') if body.get('pass') else None
    print('attacker learned: wallet', wcode, 'request', req_id, 'pass', jti, '(None = not visible on the relay)')

    atk = b.new_context().new_page(); atk.goto(U + '#/')
    def inject(type_, data, to='*'):
        msg = {'id': 'x' + str(random.random())[2:12], 'room': RM, 'from': 'company:co', 'fromRole': 'company', 'to': to, 'type': type_, 'data': data, 'ts': int(time.time() * 1000)}
        atk.evaluate('async ([r, m]) => fetch("/api/relay/" + r, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(m) })', [RM, msg])
    def wallet_state():
        return phone.evaluate('''async () => new Promise(res => { const r = indexedDB.open("zero-pass"); r.onsuccess = () => { const t = r.result.transaction("kv").objectStore("kv").get("wallet:state"); t.onsuccess = () => res(JSON.parse(JSON.stringify(t.result, (k, v) => (v && v.constructor && v.constructor.name === "CryptoKey") ? "key" : v))); }; })''')

    # 1) تزوير "ألغت الشركة تصريحك"
    inject('pass-status', {'jti': jti or 'X', 'revoked': True, 'suspended': False}, wcode); phone.wait_for_timeout(3500)
    phone.click('[data-a="back"]') if phone.query_selector('.w-passview [data-a="back"]') else None
    st = wallet_state(); p0 = st['passes'][0]
    check('1', 'fake "pass revoked" to the visitor', not p0.get('revoked') and not p0.get('suspended'))

    # 2) تزوير رفض طلب سبق قبوله، مع نص احتيالي
    inject('decision', {'requestId': req_id or 'X', 'status': 'rejected', 'reason': ['اتصل على 0500000000 لاستلام تصريحك', 'Call 0500000000']}, wcode); phone.wait_for_timeout(3500)
    st = wallet_state()
    check('2', 'fake rejection with a scam message', all(r['status'] != 'rejected' for r in st['requests']))

    # 3) دعوة مزوّرة باسم مضيف وهمي
    inject('invite', {'id': 'INV-FAKE1', 'nonce': 'n', 'aud': 'rawasi', 'host': ['المدير العام', 'CEO'], 'details': {'vtype': 'visitor', 'branch': 'RUH', 'zone': 'LOB', 'purpose': 'meet', 'durH': 2}}, wcode); phone.wait_for_timeout(3500)
    st = wallet_state()
    check('3', 'fake invite with an invented host', not any(i['id'] == 'INV-FAKE1' for i in st['invites']))

    # 4) تصريح مزوّر يتحط في محفظة الزائر
    fake = 'eyJhbGciOiJFUzI1NiJ9.' + base64.urlsafe_b64encode(json.dumps({'jti': 'FAKE01', 'b': 'RUH', 'z': 'ZS', 't': 'v', 'nbf': 0, 'exp': 4102444800}).encode()).decode().rstrip('=') + '.sig'
    inject('decision', {'requestId': req_id or 'X', 'status': 'approved', 'pass': fake}, wcode); phone.wait_for_timeout(3500)
    st = wallet_state()
    check('4', 'forged pass pushed into the wallet', not any(x['c'].get('jti') == 'FAKE01' for x in st['passes']))

    # 5) "تأكيد حذف الاسم" مزوّر
    inject('withdraw-ok', {'requestId': req_id or 'X'}, wcode); phone.wait_for_timeout(3000)
    st = wallet_state()
    check('5', 'fake "company deleted your name"', not any(r.get('withdrawn') == 'confirmed' for r in st['receipts']))

    # 6) زر العرض "الشركة تلغيه" من جهاز غريب: يلغي تصريح حقيقي
    inject('scenario', {'kind': 'revoke'}, '*'); portal.wait_for_timeout(3500)
    revoked = portal.evaluate('''async () => new Promise(res => { const r = indexedDB.open("zero-pass"); r.onsuccess = () => { const t = r.result.transaction("kv").objectStore("kv").get("company:state"); t.onsuccess = () => res(t.result.passes.filter(p => p.revoked).length); }; })''')
    check('6', 'stranger triggers "company revokes" on the real company', revoked == 0, f'(revoked passes: {revoked})')

    # 7) وضع غش وهمي على البوابة: الزائر الحقيقي ينرفض
    inject('scenario', {'kind': 'tamper'}, '*'); gate.wait_for_timeout(2500)
    phone.goto(join.split('#')[0] + '#/wallet?room=' + RM); phone.wait_for_selector('.passbtn'); phone.click('.passbtn'); phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.click('[data-a="tap"]')
    gate.wait_for_selector('.g-match, .g-result', timeout=15000)
    ok7 = bool(gate.query_selector('.g-match'))
    check('7', 'stranger switches the gate into a fake-attack mode', ok7)

    # 8) إعادة رمز قديم التقطه المهاجم من المُرحّل (بعد 35 ثانية)
    if gate.query_selector('[data-a="decide"][data-o="cancel"]'): gate.click('[data-a="decide"][data-o="cancel"]')
    taps = [m for m in (json.loads(x) for x in seen) if m['type'] == 'tap']
    gate.wait_for_timeout(500)
    # المهاجم يشوف رسائل الجوال أيضًا: نلتقطها من المُرحّل مباشرة
    allm = atk.evaluate('async r => (await (await fetch("/api/relay/" + r)).json()).msgs', RM)
    tapm = [m for m in allm if m['type'] == 'tap']
    if tapm:
        atk.wait_for_timeout(35000)
        inject('tap', tapm[-1]['data'], '*'); gate.wait_for_selector('.g-result, .g-match', timeout=15000)
        check('8', 'replay of a captured gate code after 35 s', not gate.query_selector('.g-match'))
    else:
        check('8', 'replay of a captured gate code', True, '(no tap visible)')

    # 9) المُرحّل: رسائل ضخمة وغرف غير صالحة، وإغراق الغرفة
    big = atk.evaluate('async r => (await fetch("/api/relay/" + r, { method: "POST", body: JSON.stringify({ id: "big", type: "x", data: "a".repeat(60000) }) })).status', RM)
    badroom = atk.evaluate('async () => (await fetch("/api/relay/../x", { method: "POST", body: "{}" })).status')
    check('9a', 'oversized message refused', big == 413, f'(status {big})')
    mid = atk.evaluate('async r => (await fetch("/api/relay/" + r, { method: "POST", body: JSON.stringify({ id: "mid", type: "x", data: "a".repeat(20000) }) })).status', RM)
    check('9b', '20 KB message refused (real messages are under 5 KB)', mid == 413, f'(status {mid})')
    flood = atk.evaluate('async r => { let ok = 0; for (let i = 0; i < 1700; i++) { const s = (await fetch("/api/relay/" + r, { method: "POST", body: JSON.stringify({ id: "f" + i, type: "spam", data: "z".repeat(1000) }) })).status; if (s === 200) ok++; } return ok; }', RM)
    check('9c', 'room flood (1700 messages) capped', flood < 1700, f'(accepted {flood})')

    b.close()

print('\nSUMMARY'); [print(' ', k, 'blocked' if ok else 'VULNERABLE') for k, ok in results]
sys.exit(0 if all(ok for _, ok in results) else 1)
