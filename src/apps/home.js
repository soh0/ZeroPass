// الصفحة الرئيسية
import { html, T, icon, MARK, passCard, attachTilt, lang, setLang, onLang } from '../ui/kit.js';
import { inArtifact } from '../net/room.js';

const DEMO = { jti: 'R7K2QX', t: 'c', b: 'RUH', z: 'ZS', e: 1, nbf: Math.floor(new Date().setHours(9, 0, 0, 0) / 1000), exp: Math.floor(new Date().setHours(17, 0, 0, 0) / 1000) };

export function mountHome(root) {
  root.classList.add('home');
  let off = () => {};
  function render() {
    root.innerHTML = String(html`<div class="h-wrap">
      <header class="h-top"><a class="h-logo" href="#/">${MARK(30)}<b>Zero Pass</b></a>
        <button class="btn ghost sm" data-a="lang" type="button">${icon('globe', 16)}${lang() === 'ar' ? 'English' : 'العربية'}</button></header>
      <section class="h-hero">
        <div class="h-copy">
          <h1>${T(['توثّق مرة، وتدخل أي مكان', 'Verify once, enter anywhere'])}</h1>
          <p class="lead">${T(['Zero Pass محفظة هوية في جوالك. توثّق مرة وحدة عبر نفاذ، وبعدها أي جهة تتحقق منك بثواني، بدون ما تصوّر هويتك أو تخزّن رقمها. نبدأ بدخول الزوار والمقاولين للشركات.', 'Zero Pass is an ID wallet on your phone. Verify once with Nafath, then any organisation can check you in seconds, without photographing your ID or storing its number. We start with visitors and contractors entering companies.'])}</p>
          <div class="h-cta">
            <a class="btn primary big" href="#/tour">${icon('play', 20)}${T(['ابدأ الجولة', 'Start the tour'])}</a>
            <a class="btn ghost big" href="#/present">${icon('present', 20)}${T(['اعرض للحضور', 'Present to an audience'])}</a>
          </div>
          <p class="small muted">${T(['الجولة على جهاز واحد. العرض يخلي الحضور يجربون بجوالاتهم.', 'The tour runs on one device. Presenting lets the audience use their own phones.'])}</p>
        </div>
        <div class="h-card">${passCard(DEMO, { state: 'active', seed: 'zero-pass-demo-seal-7Kq2' })}</div>
      </section>
      ${inArtifact() ? html`<section class="h-try" aria-labelledby="tryT">
        <h2 id="tryT">${T(['جرّبه على جهازين', 'Try it on two devices'])}</h2>
        <p class="muted">${T(['افتح هذا الرابط على اللابتوب وعلى جوالك. اللابتوب يصير الشركة والبوابة، والجوال يصير محفظة الزائر، ويتكلمون مع بعض مباشرة.', 'Open this link on your laptop and on your phone. The laptop becomes the company and the gate, the phone becomes the visitor wallet, and they talk to each other live.'])}</p>
        <div class="row wrap">
          <a class="btn primary" href="#/lab">${icon('building', 18)}${T(['هذا اللابتوب: الشركة والبوابة', 'This laptop: company and gate'])}</a>
          <a class="btn ghost" href="#/wallet">${icon('phone', 18)}${T(['هذا جوالي: محفظة الزائر', 'This is my phone: visitor wallet'])}</a>
        </div>
      </section>` : ''}
      <section class="h-why" aria-labelledby="whyT">
        <h2 id="whyT">${T(['ليش الجهات تبيه', 'Why organisations want it'])}</h2>
        <div class="h-grid">
          <div class="h-point">${icon('shieldok', 24)}<b>${T(['اللي ما عندك ما يتسرّب منك', 'What you never hold cannot leak'])}</b><span>${T(['ما تخزّن أرقام هويات ولا صورها. غرامات نظام حماية البيانات الشخصية تصل إلى 5 ملايين ريال.', 'No ID numbers or ID photos on file. Saudi data-protection fines reach SAR 5 million.'])}</span></div>
          <div class="h-point">${icon('clock', 24)}<b>${T(['استقبال أسرع', 'A faster front desk'])}</b><span>${T(['الزائر يسجّل قبل ما يوصل، وعند الباب مسح ومطابقة بالعين خلال ثواني. بدون نماذج.', 'Visitors register before they arrive. At the door: one scan and a glance at the ID. No forms.'])}</span></div>
          <div class="h-point">${icon('chart', 24)}<b>${T(['سجل تقدر تعتمد عليه', 'A log you can rely on'])}</b><span>${T(['مين داخل فعلًا، وكل محاولة غش مسجّلة، والأسماء تنحذف لحالها بعد 30 يوم.', 'Who is really inside, every cheat attempt recorded, and names deleted automatically after 30 days.'])}</span></div>
        </div>
      </section>
      <section class="h-roles" aria-labelledby="rolesT">
        <h2 id="rolesT">${T(['أو افتح جهاز محدد', 'Or open a single device'])}</h2>
        <div class="h-grid">
          <a class="h-role" href="#/wallet">${icon('phone', 26)}<b>${T(['محفظة الزائر', 'Visitor wallet'])}</b><span>${T(['التوثيق، طلب التصريح، وعرض الرمز للبوابة.', 'Verify, request a pass, and show the code at the gate.'])}</span></a>
          <a class="h-role" href="#/portal">${icon('building', 26)}<b>${T(['بوابة الشركة', 'Company portal'])}</b><span>${T(['الطلبات، الدعوات، اللوحة، والصلاحيات.', 'Requests, invites, dashboard and access.'])}</span></a>
          <a class="h-role" href="#/gate">${icon('gate', 26)}<b>${T(['جهاز البوابة', 'Gate kiosk'])}</b><span>${T(['تابلت الحارس: يقرأ الرمز، ويسأل الشركة، ويسجّل الدخول.', 'The guard tablet: reads the code, asks the company, records the entry.'])}</span></a>
        </div>
      </section>
      <section class="h-truth">
        <div><h3>${icon('shieldok', 20)}${T(['حقيقي في هذا النموذج', 'Real in this prototype'])}</h3><p>${T(['التوقيع والتحقق (ECDSA P-256)، الإفصاح الانتقائي بصيغة SD-JWT، ربط التصريح بمفتاح الجوال، تشفير الأسماء بين الأجهزة، تسجيل البوابات، والقرار المركزي ضد تكرار الرمز.', 'Signing and verification (ECDSA P-256), SD-JWT selective disclosure, phone-bound passes, encrypted names between devices, gate registration, and a central decision against code reuse.'])}</p></div>
        <div><h3>${icon('info', 20)}${T(['محاكاة', 'Simulated'])}</h3><p>${T(['نفاذ وشركة المقاول (مفاتيحهم مضمّنة للعرض)، و"قرّب من البوابة" بدل NFC. الشركة والفروع والأشخاص تجريبيين.', 'Nafath and the contractor’s employer (demo keys), and “tap on the gate” instead of NFC. The company, branches and people are fictional.'])}</p></div>
      </section>
    </div>`);
    off(); off = attachTilt(root);
  }
  root.addEventListener('click', e => { if (e.target.closest('[data-a="lang"]')) setLang(lang() === 'ar' ? 'en' : 'ar'); });
  const offLang = onLang(render);
  render();
  return { destroy() { off(); offLang(); } };
}
