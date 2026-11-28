# مسار الكاميرا الحقيقي: رمز من شاشة الجوال → فيديو كاميرا وهمية → قراءة → تحقق → مطابقة الحارس
# يحتاج: pip install playwright && playwright install chromium، و ffmpeg
# والخادم شغّال: npm run dev   (أو ZP_URL=https://… لنسخة منشورة)
import os, subprocess, time
from playwright.sync_api import sync_playwright

U = os.environ.get('ZP_URL', 'http://localhost:8787/'); ROOM = 'CAM' + str(int(time.time()) % 1000)
png = 'test-results/qr.png'; y4m = 'test-results/qr.y4m'
os.makedirs('test-results', exist_ok=True)
with sync_playwright() as p:
    a = p.chromium.launch()
    laptop = a.new_context(viewport={'width': 1280, 'height': 860}, reduced_motion='reduce').new_page()
    phone = a.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce', device_scale_factor=2).new_page()
    laptop.goto(U + f'#/portal?room={ROOM}')
    laptop.click('[data-to="gates"]'); laptop.click('[data-form="pair"] [type="submit"]')
    pair = laptop.get_attribute('[data-pairlink]', 'href')
    laptop.click('[data-to="invite"]'); join = laptop.get_attribute('[data-join]', 'href')
    phone.goto(join); phone.wait_for_timeout(600)
    phone.click('[data-a="introSkip"]'); phone.click('[data-a="introNext"]')
    phone.fill('[name="fullName"]', 'خالد سعد العمري')
    phone.click(f'.nf-num:has-text("{phone.inner_text(".nf-code").strip()}")'); phone.wait_for_selector('.w-code')
    phone.click('[data-a="newRequest"]'); phone.click('[data-a="toConsent"]'); phone.click('[data-a="send"]')
    laptop.click('[data-to="inbox"]'); laptop.wait_for_selector('.req-h'); laptop.click('.req-h'); laptop.wait_for_timeout(600); laptop.click('.decide [type="submit"]')
    phone.wait_for_selector('.w-passview .pass'); phone.click('[data-a="showQR"]'); phone.wait_for_selector('.qrbox svg'); phone.wait_for_timeout(300)
    t0 = time.time()
    phone.locator('.qrframe').screenshot(path=png)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-loop', '1', '-i', png, '-t', '4', '-r', '10', '-vf', 'scale=480:480,pad=640:480:80:0:white', '-pix_fmt', 'yuv420p', y4m], check=True)
    g = p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', f'--use-file-for-fake-video-capture={y4m}'])
    kiosk = g.new_context(viewport={'width': 1024, 'height': 768}).new_page()
    kiosk.goto(pair); kiosk.wait_for_selector('[data-a="camOn"]', timeout=15000)
    print('BarcodeDetector available:', kiosk.evaluate("'BarcodeDetector' in window"))
    kiosk.click('[data-a="camOn"]')
    kiosk.wait_for_selector('.g-match', timeout=20000)
    print('camera → company → guard screen:', kiosk.inner_text('.g-name'), '| seconds since code was shown:', round(time.time() - t0, 1))
    kiosk.click('[data-a="decide"][data-o="admit"]'); kiosk.wait_for_selector('text=تفضّل بالدخول')
    kiosk.screenshot(path='test-results/cam-result.png')
    print('admitted')
    g.close(); a.close()
