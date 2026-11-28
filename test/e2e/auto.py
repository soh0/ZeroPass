# الجولة التلقائية من البداية للنهاية على جهاز واحد
# يحتاج: pip install playwright && playwright install chromium
# والخادم شغّال: npm run dev   (أو ZP_URL=https://… لنسخة منشورة)
import os, time
from playwright.sync_api import sync_playwright
os.makedirs('test-results', exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={'width': 1440, 'height': 900}).new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(os.environ.get('ZP_URL', 'http://localhost:8787/') + '#/tour'); pg.wait_for_timeout(800)
    pg.click('[data-a="restart"]'); pg.wait_for_timeout(1500)
    t = time.time(); pg.click('[data-a="play"]')
    seen = []
    while time.time() - t < 150:
        on = pg.inner_text('.t-steps li.on')
        if not seen or seen[-1] != on: seen.append(on); print(round(time.time() - t), 's', on.replace('\n', ' '))
        if 'الخلاصة' in on and 'تشغيل' in pg.inner_text('[data-a="play"]'): break
        pg.wait_for_timeout(500)
    pg.wait_for_timeout(800); pg.screenshot(path='test-results/auto-end.png')
    summary = pg.inner_text('.t-sum') if pg.query_selector('.t-sum') else ''
    print('summary:', summary.replace('\n', ' | '))
    print('total', round(time.time() - t), 's; errors', errs)
    assert 'الخلاصة' in seen[-1] and not errs
    # الخلاصة محسوبة: صفر أرقام هوية عند الشركة، ومحاولات الغش الأربع انرفضت
    nums = pg.eval_on_selector_all('.t-sum li b', 'els => els.map(e => e.innerText)')
    log = pg.evaluate('''async () => new Promise(res => { const r = indexedDB.open("zero-pass"); r.onsuccess = () => { const t = r.result.transaction("kv").objectStore("kv").get("tour-company:state"); t.onsuccess = () => res(t.result.log.map(l => l.kind + ":" + (l.reason || ""))); }; })''')
    print('log:', log)
    assert nums[1].strip() in ('0', '٠'), 'company must hold no ID number: ' + nums[1]
    assert nums[3].strip() in ('4', '٤'), 'all four cheat attempts must be refused and logged: ' + nums[3]
    b.close()
