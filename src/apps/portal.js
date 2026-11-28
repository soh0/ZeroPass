// بوابة الشركة (الواجهة): صندوق الطلبات، الدعوات، اللوحة، البوابات، الصلاحيات
// ----------------------------------------------------------------------------
// كل قرار يمر على محرك الشركة (company-core.js). الواجهة تخفي وتعطّل اللي خارج صلاحية
// الموظف، لكن الحماية الحقيقية في المحرك: يرفض حتى لو انطلب الإجراء مباشرة.
// ----------------------------------------------------------------------------
import { createCompany, ROLES, PERM_NAMES } from './company-core.js';
import { REQ_CHECKS } from '../core/creds.js';
import { shownPresence, PRESENCE } from '../core/access.js';
import { shortCode } from '../core/proto.js';
import {
  sep, html, raw, T, icon, esc, fmtTime, fmtDayTime, fmtAgo, fmtNum, fmtShortDay, COMPANY, BRANCHES, ZONES, VTYPES, PURPOSES,
  bName, optGroup, val, sleep, sound, toast, lensBlock, decodeJws, short, lang, setLang, lensOn, setLens, onLang, onLensChange,
  weekdayName, vt, qrSvg, deferWhileTyping
} from '../ui/kit.js';

/** أسباب الرفض بشكل مختصر للسجل (محلية من البوابة أو مركزية من الشركة). */
const DENY_SHORT = {
  format: ['رمز غير صالح', 'Invalid code'], seal: ['ختم مكسور (تزوير)', 'Broken seal (forged)'], holder: ['جوال غير صاحبه (نسخ)', 'Wrong phone (copied)'],
  fresh: ['رمز قديم (صورة)', 'Stale code (photo)'], replay: ['رمز مستخدم (لقطة شاشة أو بوابة ثانية)', 'Reused code (screenshot or another gate)'], branch: ['فرع ثاني', 'Wrong branch'],
  time: ['خارج الوقت', 'Outside visit time'], schedule: ['خارج الجدول', 'Outside schedule'], status: ['ملغى', 'Revoked'], revoked: ['ملغى', 'Revoked'],
  suspended: ['معلّق', 'Suspended'], inside: ['مسجّل داخل', 'Already inside'], used: ['لمرة وحدة ومستخدم', 'Single-use, used'], 'not-inside': ['ما له دخول', 'No entry recorded'],
  unknown: ['تصريح غير معروف', 'Unknown pass'], gate: ['بوابة موقوفة', 'Gate deactivated'], 'expired-auth': ['انتهت مهلة التأكيد', 'Confirmation expired']
};
/** أنواع أحداث سجل البوابات. */
const EVENTS = {
  deny: ['مرفوض', 'Denied'], authz: ['مسموح مبدئيًا (بانتظار الحارس)', 'Pre-approved (awaiting guard)'], entry: ['دخل', 'Entered'], exit: ['خرج', 'Exited'],
  mismatch: ['الهوية ما تطابق', 'ID mismatch'], cancel: ['ما دخل', 'Did not enter'], expire: ['انتهت المهلة', 'Timed out'], void: ['تصحيح', 'Correction']
};
const EV_TONE = { deny: 'rejected', mismatch: 'rejected', entry: 'approved', exit: 'returned', authz: 'new', cancel: 'returned', expire: 'returned', void: 'new' };

const REQ_NAMES = {
  signature: ['الطلب موقّع بمفتاح الزائر، وما تعدّل', 'Signed by the visitor, unaltered'],
  audience: ['موجّه لـ{c} تحديدًا', 'Addressed to {c}'],
  fresh: ['جديد (صالح 5 دقائق)', 'Fresh (valid 5 min)'],
  nonce: ['رمز التحقق لمرة وحدة سليم', 'One-time code is valid'],
  identity: ['ختم نفاذ سليم', 'Nafath seal is valid'],
  disclosures: ['الاسم مطابق لختم نفاذ', 'Name matches Nafath’s seal'],
  binding: ['المرسل هو صاحب الهوية نفسه', 'Sender owns this identity']
};
const REJECT_REASONS = [
  ['ما فيه موعد مسجّل لهذي الزيارة', 'No appointment is booked for this visit'],
  ['الفرع ما يستقبل زوار هذا اليوم', 'The branch is not receiving visitors today'],
  ['نحتاج تنسيق مسبق مع المضيف', 'Please coordinate with your host first']
];
// entry: 'single' = دخول لمرة وحدة (التوصيل)، 'multi' = يدخل ويطلع أكثر من مرة خلال المدة
const TEMPLATES = {
  meet: { label: ['اجتماع', 'Meeting'], vtype: 'visitor', zone: 'Z7', purpose: 'meet', dur: '2', entry: 'multi' },
  maint: { label: ['صيانة', 'Maintenance'], vtype: 'contractor', zone: 'ZS', purpose: 'maint', dur: '9', entry: 'multi' },
  deliv: { label: ['توصيل', 'Delivery'], vtype: 'visitor', zone: 'ZL', purpose: 'deliv', dur: '1', entry: 'single' }
};
const ACTIONS = {
  approve: ['قبل طلب {id}', 'approved {id}'], rejected: ['رفض طلب {id}', 'rejected {id}'], returned: ['رجّع طلب {id}', 'returned {id}'],
  invite: ['دعا {wallet} لـ{branch}', 'invited {wallet} to {branch}'], revoke: ['ألغى التصريح {jti}', 'revoked pass {jti}'],
  unrevoke: ['أعاد تفعيل {jti}', 'restored pass {jti}'], policy: ['غيّر شروط القبول', 'changed approval rules'],
  'user-update': ['عدّل صلاحيات {id}', 'changed access for {id}'], 'user-add': ['أضاف موظف {id}', 'added employee {id}'],
  denied: ['حاول إجراء خارج صلاحيته ({perm})', 'attempted an action outside their access ({perm})'],
  withdraw: ['الزائر سحب موافقته على {id}، والاسم انحذف', 'visitor withdrew consent for {id}; name deleted'],
  time: ['قدّم الزمن {days} يوم (عرض الاحتفاظ)', 'moved time {days} days (retention demo)'],
  'pair-create': ['أنشأ رمز تسجيل بوابة لـ{branch}', 'created a gate registration code for {branch}'], pair: ['سُجّلت بوابة {gid} في {branch}', 'gate {gid} registered at {branch}'],
  'gate-on': ['أعاد تفعيل البوابة {gid}', 'reactivated gate {gid}'], 'gate-off': ['أوقف البوابة {gid}', 'deactivated gate {gid}'],
  unsuspend: ['فك تعليق التصريح {jti}', 'lifted the suspension on {jti}']
};

export async function mountPortal(root, { makeBus, ns = 'company', embedded = false, emit = () => {} }) {
  const bus = makeBus('company');
  const co = await createCompany({ bus, ns });
  const U = { page: 'inbox', open: null, revealed: new Set(), tpl: 'meet', inv: { wallet: '', vtype: 'visitor', branch: 'RUH', zone: 'Z7', purpose: 'meet', dur: '2', entry: 'multi', days: [0, 1, 2, 3, 4], from: '08:00', to: '16:00', weeks: 4 }, fBranch: 'all', fRes: 'all', addOpen: false, dec: {}, pairing: null, pairBranch: 'RUH' };
  // روابط الانضمام تحمل الغرفة وبصمة مفتاح الشركة، فالمحفظة والبوابة تتأكد إنها تكلم هذي الشركة بالذات
  const base = () => location.origin + location.pathname;
  const roomQ = () => (bus.room && bus.room !== 'LOCAL' ? 'room=' + bus.room + '&' : '');
  const joinLink = () => `${base()}#/wallet?${roomQ()}ck=${co.tp}`;
  const pairLink = pr => `${base()}#/gate?${roomQ()}pair=${pr.secret}&ck=${co.tp}`;
  root.classList.add('portal');
  if (embedded) root.classList.add('embedded');
  const S = () => co.S;
  const me = () => co.actor();

  co.on((type, d) => {
    if (type === 'notify') {
      if (d.host && d.host !== me().id && me().role !== 'admin') return;
      toast(T(d.msg, { ...d.vars, b: d.vars?.b ? bName(d.vars.b) : '' }), d.kind);
      sound('notify');
    }
    if (type === 'change') { emit('change'); schedule(); }
  });
  let rT = null;
  // التغييرات اللي تجي من برّا (طلب جديد، حدث بوابة) ما تمسح اللي يكتبه الموظف
  const refresh = deferWhileTyping(root, () => render());
  const schedule = () => { clearTimeout(rT); rT = setTimeout(refresh, 40); };

  /* ---------- الهيكل ---------- */
  function pages() {
    const p = [];
    if (co.can('approve') || co.can('invite')) p.push(['inbox', 'inbox', ['طلبات الزيارة', 'Visit requests']]);
    if (co.can('invite')) p.push(['invite', 'send', ['دعوة زائر', 'Invite a visitor']]);
    if (co.can('log') || co.can('revoke')) p.push(['dash', 'chart', ['لوحة الزيارات', 'Visits dashboard']]);
    if (co.can('gates')) p.push(['gates', 'gate', ['أجهزة البوابات', 'Gate devices']]);
    if (co.can('users')) p.push(['access', 'users', ['الموظفين والصلاحيات', 'Staff and access']]);
    return p;
  }
  function view() {
    const ps = pages();
    if (!ps.some(p => p[0] === U.page)) U.page = ps[0]?.[0] || 'none';
    const newCount = S().requests.filter(r => r.status === 'new').length;
    return html`<div class="p-layout">
      <aside class="p-side">
        <div class="p-brand"><span class="cobadge">${T(COMPANY.mark)}</span><div><b>${T(COMPANY.name)}</b><small>${T(['بوابة الموظفين', 'Staff portal'])}</small><small class="cocode" data-cocode title="${T(['الزوار يقارنون هذا الرمز قبل ما يرسلون بياناتهم', 'Visitors compare this code before sending their data'])}">${T(['رمز الشركة', 'Company code'])} <b class="num" dir="ltr">${shortCode(co.tp)}</b></small></div></div>
        <nav class="p-nav" aria-label="${T(['أقسام البوابة', 'Portal sections'])}">${ps.map(([k, ic, l]) => html`<button type="button" data-a="page" data-to="${k}" class="${U.page === k ? 'on' : ''}" ${U.page === k ? raw('aria-current="page"') : ''}>${icon(ic, 19)}<span>${T(l)}</span>${k === 'inbox' && newCount ? html`<em class="count">${fmtNum(newCount)}</em>` : ''}</button>`)}</nav>
        <div class="p-me">
          <label for="actor">${T(['تسجيل دخول تجريبي', 'Demo sign-in'])}</label>
          <select id="actor" data-c="actor">${S().employees.filter(e => e.active).map(e => html`<option value="${e.id}" ${e.id === me().id ? raw('selected') : ''}>${T(e.name)}: ${T(ROLES[e.role].name)}</option>`)}</select>
          <p class="small muted">${me().role === 'admin' ? T(['كل الفروع والأماكن', 'All branches and areas']) : T(['{b}، {z}', '{b}; {z}'], { b: me().branches.map(bName).join(T(['، ', ', '])), z: me().zones.map(z => T(ZONES[z].short)).join(T(['، ', ', '])) })}</p>
          <div class="row"><button class="iconbtn" data-a="lang" aria-label="Language">${icon('globe', 18)}</button><button class="iconbtn ${lensOn() ? 'on' : ''}" data-a="lens" aria-label="${T(['العدسة التقنية', 'Tech lens'])}" aria-pressed="${lensOn()}">${icon('lens', 18)}</button></div>
        </div>
      </aside>
      ${raw(embedded ? '<section class="p-main" aria-label="' + esc(T(COMPANY.name)) + '">' : '<main class="p-main">')}${U.page === 'inbox' ? vInbox() : U.page === 'invite' ? vInvite() : U.page === 'dash' ? vDash() : U.page === 'gates' ? vGates() : U.page === 'access' ? vAccess() : html`<p class="muted">${T(['ما عندك صلاحيات في هذي البوابة.', 'You have no access here.'])}</p>`}${raw(embedded ? '</section>' : '</main>')}
    </div>`;
  }

  /* ---------- صندوق الطلبات ---------- */
  function vInbox() {
    const rs = S().requests.filter(r => r.kind !== 'invite');
    const pol = S().policy, admin = co.can('users');
    const valid = rs.filter(r => r.status === 'new' && !co.policyFails(r).length && co.can('approve', { branch: r.branch }));
    return html`<header class="p-h"><div><h1>${T(['طلبات الزيارة', 'Visit requests'])}</h1><p class="muted">${T(['كل طلب يتحقق منه النظام آليًا قبل ما يوصلك.', 'Every request is verified automatically before you see it.'])}</p></div>
      ${valid.length > 1 && co.can('approve') ? html`<button class="btn solid" data-a="approveAll" type="button">${icon('check', 18)}${T(['اقبل الطلبات السليمة ({n})', 'Approve valid requests ({n})'], { n: fmtNum(valid.length) })}</button>` : ''}</header>
      <section class="p-card rules">
        <h2>${T(['شروط القبول', 'Approval rules'])}</h2>
        ${[['full', ['نطلب الاسم الكامل الموثّق من كل زائر.', 'We require the full verified name from every visitor.']], ['emp', ['المقاول لازم يقدّم إثبات عمل ساري من شركته.', 'Contractors must present valid proof of employment.']], ['escort', ['دخول غرفة الخوادم يتطلب مرافقة.', 'Server room entry requires an escort.']]].map(([k, l]) => html`<label class="rule"><input type="checkbox" data-c="policy" data-k="${k}" ${pol[k] ? raw('checked') : ''} ${!admin ? raw('disabled') : ''}><span>${T(l)}</span></label>`)}
        ${!admin ? html`<p class="small muted">${T(['تعديل الشروط لمدير النظام فقط.', 'Only an administrator can change these rules.'])}</p>` : ''}
      </section>
      ${rs.length ? html`<ul class="reqs">${rs.map(vReq)}</ul>` : html`<div class="p-empty">${icon('inbox', 40)}<h2>${T(['ما فيه طلبات بعد', 'No requests yet'])}</h2><p class="muted">${T(['أول ما يرسل زائر طلب من محفظته، يظهر هنا خلال ثانية.', 'When a visitor sends a request from their wallet, it shows up here within a second.'])}</p></div>`}`;
  }
  function vReq(r) {
    const open = U.open === r.id;
    const fails = co.policyFails(r);
    const scopeOk = co.can('approve', { branch: r.branch });
    const st = { new: ['جديد', 'New'], approving: ['جاري الإصدار', 'Issuing'], approved: ['مقبول', 'Approved'], rejected: ['مرفوض', 'Rejected'], returned: ['مرجَّع للزائر', 'Returned'] }[r.status] || ['—', '—'];
    const reveal = !U.revealed.has(r.id);
    const checks = REQ_CHECKS.map(k => [k, r.verify.checks[k]]);
    return html`<li class="req ${open ? 'open' : ''} ${r.status}">
      <button type="button" class="req-h" data-a="openReq" data-id="${r.id}" aria-expanded="${open}">
        <span class="avatar ${r.verify.ok ? 'ok' : 'bad'}">${r.name ? r.name.trim()[0] : '؟'}</span>
        <span class="req-who"><b>${r.name || T(['اسم محذوف', 'Name deleted'])}${r.firstOnly ? html` <small class="muted">${T(['(الاسم الأول فقط)', '(first name only)'])}</small>` : ''}</b><small>${T(VTYPES[r.role === 'contractor' ? 'c' : 'v'])}${sep()}${bName(r.branch)}${sep()}${T(PURPOSES[r.purpose] || PURPOSES.meet)}</small></span>
        <span class="req-r"><span class="st ${r.status}">${T(st)}</span><small class="muted">${fmtAgo(r.at)}</small></span>
      </button>
      ${open ? html`<div class="req-b">
        <div class="req-cols">
          <div>
            <h3>${T(['التحقق الآلي', 'Automatic checks'])}</h3>
            <ul class="vlist ${reveal ? 'reveal' : ''}">${checks.map(([k, ok], i) => html`<li class="${ok ? 'y' : 'n'}" style="--i:${i}">${icon(ok ? 'check' : 'x', 15)}${T(REQ_NAMES[k], { c: T(COMPANY.name) })}</li>`)}
              ${r.role === 'contractor' ? html`<li class="${r.employment?.ok ? 'y' : 'n'}" style="--i:${checks.length}">${icon(r.employment?.ok ? 'check' : 'x', 15)}${r.employment?.missing ? T(['ما فيه إثبات عمل', 'No proof of employment']) : r.employment?.expired ? T(['إثبات العمل منتهي', 'Employment proof expired']) : T(['إثبات عمل من {e}: {r}', 'Employment at {e}: {r}'], { e: r.employment?.employer || '', r: r.employment?.role || '' })}</li>` : ''}</ul>
          </div>
          <div>
            <h3>${T(['وش وصل للشركة', 'What the company received'])}</h3>
            <ul class="got"><li>${icon('check', 14)}${r.firstOnly ? T(['الاسم الأول', 'First name']) : T(['الاسم الكامل', 'Full name'])}</li>${r.role === 'contractor' ? html`<li>${icon('check', 14)}${T(['جهة العمل والمسمى', 'Employer and job title'])}</li>` : ''}<li>${icon('check', 14)}${T(['الفرع وسبب الزيارة', 'Branch and purpose'])}</li></ul>
            <ul class="got no"><li>${icon('x', 14)}${T(['رقم الهوية', 'ID number'])}</li><li>${icon('x', 14)}${T(['تاريخ الميلاد', 'Birth date'])}</li><li>${icon('x', 14)}${T(['صورة الهوية', 'ID photo'])}</li></ul>
          </div>
        </div>
        ${r.status === 'new' ? (fails.length ? html`<div class="note bad">${icon('x', 16)}<div><b>${T(['الطلب ما يستوفي الشروط', 'This request does not meet the rules'])}</b><ul>${fails.map(f => html`<li>${T(f)}</li>`)}</ul></div></div>` : html`<div class="note ok">${icon('check', 16)}<b>${T(['الطلب يستوفي شروط الشركة', 'This request meets the company rules'])}</b></div>`) : ''}
        ${r.status === 'new' ? (!scopeOk ? html`<p class="note warn">${icon('lock', 16)}${T(['خارج صلاحيتك: هذا الطلب لـ{b}.', 'Outside your access: this request is for {b}.'], { b: bName(r.branch) })}</p>` : fails.length ? html`<div class="row wrap"><button class="btn solid" data-a="return" data-id="${r.id}" type="button">${T(['رجّع الطلب للزائر', 'Return to visitor'])}</button><button class="btn ghost" data-a="rejectOpen" data-id="${r.id}" type="button">${T(['ارفض', 'Decline'])}</button></div>` : vDecide(r)) : ''}
        ${r.reason && r.status !== 'new' ? html`<p class="small muted">${T(['السبب: {r}', 'Reason: {r}'], { r: T(r.reason) })}</p>` : ''}
        ${r.passId ? html`<p class="small muted">${T(['صدر التصريح {p}', 'Pass {p} issued'], { p: r.passId })}</p>` : ''}
        ${U.rejecting === r.id ? html`<div class="reject"><p>${T(['اختر سبب الرفض. يوصل للزائر كما هو.', 'Pick a reason. The visitor sees it as written.'])}</p>${REJECT_REASONS.map((x, i) => html`<button class="btn ghost sm" data-a="reject" data-id="${r.id}" data-i="${i}" type="button">${T(x)}</button>`)}</div>` : ''}
        ${lensBlock(T(['الطلب الموقّع (JWS)', 'Signed request (JWS)']), decodeJws(r.jws))}
      </div>` : ''}
    </li>`;
  }
  function vDecide(r) {
    const zones = Object.keys(ZONES).filter(z => co.can('approve', { branch: r.branch, zone: z }));
    const kept = U.dec[r.id] || {};
    const def = kept.zone && zones.includes(kept.zone) ? kept.zone : r.purpose === 'maint' && zones.includes('ZS') ? 'ZS' : zones[0];
    const t = Date.now();
    return html`<form class="decide" data-form="approve" data-id="${r.id}">
      <fieldset><legend>${T(['المكان المسموح', 'Allowed area'])}</legend>${optGroup('zone', Object.keys(ZONES).map(z => [z, T(ZONES[z].short)]), def, { cls: 'three', disabled: z => !zones.includes(z) })}</fieldset>
      <fieldset><legend>${T(['مدة التصريح', 'Pass duration'])}</legend>${optGroup('dur', [['2', T(['ساعتين', '2 hours']), `${fmtTime(t)} – ${fmtTime(t + 72e5)}`], ['9', T(['يوم عمل', 'Work day']), `${fmtTime(t)} – ${fmtTime(t + 324e5)}`], ['rec', T(['متكرر 4 أسابيع', 'Recurring, 4 weeks']), T(['أحد إلى خميس، 8 إلى 4', 'Sun–Thu, 8–4'])]], kept.dur || '2', { cls: 'three' })}</fieldset>
      <div class="row wrap"><button class="btn solid" type="submit">${icon('check', 18)}${T(['اقبل وأصدر التصريح', 'Approve and issue pass'])}</button><button class="btn ghost" data-a="rejectOpen" data-id="${r.id}" type="button">${T(['ارفض', 'Decline'])}</button></div>
    </form>`;
  }

  /* ---------- الدعوة ---------- */
  function vInvite() {
    const f = U.inv;
    const branches = Object.keys(BRANCHES).filter(b => co.can('invite', { branch: b }));
    if (!branches.includes(f.branch)) f.branch = branches[0];
    const zones = Object.keys(ZONES).filter(z => co.can('invite', { branch: f.branch, zone: z }));
    if (!zones.includes(f.zone)) f.zone = zones[0];
    const known = [...new Set(S().requests.map(r => r.wallet).concat(S().invites.map(i => i.wallet)))].slice(0, 4);
    const sent = S().invites.slice(0, 6);
    return html`<header class="p-h"><div><h1>${T(['دعوة زائر', 'Invite a visitor'])}</h1><p class="muted">${T(['الزائر يوصله التصريح في محفظته. ما تحتاج صورة هويته ولا رقم جواله.', 'The pass arrives in the visitor’s wallet. No ID photo or phone number needed.'])}</p></div></header>
      <form class="p-card invite" data-form="invite">
        <fieldset><legend>${T(['قالب', 'Template'])}</legend><div class="tpls">${Object.entries(TEMPLATES).map(([k, t]) => html`<button type="button" class="tpl ${U.tpl === k ? 'on' : ''}" data-a="tpl" data-k="${k}">${T(t.label)}</button>`)}</div></fieldset>
        <div class="field">
          <label for="wcode">${T(['رمز محفظة الزائر', 'Visitor wallet code'])}</label>
          <input id="wcode" name="wallet" dir="ltr" autocomplete="off" spellcheck="false" placeholder="ZP-XXXX" value="${f.wallet}" required pattern="ZP-[A-Z0-9]{4}">
          ${known.length ? html`<div class="chips">${known.map(w => html`<button type="button" class="chip btnchip" data-a="pickWallet" data-w="${w}" dir="ltr">${w}</button>`)}</div>` : html`<small class="muted">${T(['يظهر أعلى شاشة محفظة الزائر.', 'Shown at the top of the visitor’s wallet.'])}</small>`}
        </div>
        <fieldset><legend>${T(['نوع الزيارة', 'Visit type'])}</legend>${optGroup('vtype', [['visitor', T(VTYPES.v)], ['contractor', T(VTYPES.c)]], f.vtype, { cls: 'two' })}</fieldset>
        <fieldset><legend>${T(['الفرع', 'Branch'])}</legend>${optGroup('branch', Object.keys(BRANCHES).map(k => [k, bName(k)]), f.branch, { cls: 'three', disabled: b => !branches.includes(b) })}</fieldset>
        <fieldset><legend>${T(['المكان', 'Area'])}</legend>${optGroup('zone', Object.keys(ZONES).map(z => [z, T(ZONES[z].short)]), f.zone, { cls: 'three', disabled: z => !zones.includes(z) })}</fieldset>
        <fieldset><legend>${T(['المدة', 'Duration'])}</legend>${optGroup('dur', [['1', T(['ساعة', '1 hour'])], ['2', T(['ساعتين', '2 hours'])], ['9', T(['يوم عمل', 'Work day'])], ['rec', T(['متكرر', 'Recurring'])]], f.dur, { cls: 'four' })}</fieldset>
        ${f.dur === 'rec' ? html`<div class="recur">
          <div class="days" role="group" aria-label="${T(['الأيام', 'Days'])}">${[0, 1, 2, 3, 4, 5, 6].map(d => html`<label class="day"><input type="checkbox" name="day" value="${d}" ${f.days.includes(d) ? raw('checked') : ''}><span>${weekdayName(d)}</span></label>`)}</div>
          <div class="row wrap"><label class="field sm">${T(['من', 'From'])}<input type="time" name="from" value="${f.from}"></label><label class="field sm">${T(['إلى', 'To'])}<input type="time" name="to" value="${f.to}"></label><label class="field sm">${T(['أسابيع', 'Weeks'])}<input type="number" name="weeks" min="1" max="12" value="${f.weeks}"></label></div>
        </div>` : ''}
        ${branches.length < 3 || zones.length < 3 ? html`<p class="small muted">${icon('lock', 14)}${T(['الخيارات المعطّلة خارج صلاحيتك.', 'Disabled options are outside your access.'])}</p>` : ''}
        <button class="btn solid wide" type="submit">${icon('send', 18)}${T(['أرسل الدعوة', 'Send invite'])}</button>
      </form>
      <section class="p-card join">
        <div class="join-qr">${qrSvg(joinLink(), { ecc: 'M', size: 150 })}</div>
        <div><h2>${T(['انضمام الزوار', 'Visitor join link'])}</h2>
        <p class="small muted">${T(['الزائر يمسح هذا الرمز ليفتح محفظته. الرابط فيه بصمة مفتاح الشركة، فالمحفظة ما ترسل اسمه لأي جهة غيرها.', 'Visitors scan this to open their wallet. The link carries the company key fingerprint, so the wallet sends their name to no one else.'])}</p>
        <p class="small"><code dir="ltr" class="mono">${short(co.tp, 10)}</code></p>
        <div class="row wrap"><button class="btn ghost sm" data-a="copyJoin" type="button">${icon('copy', 16)}${T(['انسخ الرابط', 'Copy link'])}</button><a class="btn ghost sm" data-join href="${joinLink()}" target="_blank" rel="noopener">${icon('phone', 16)}${T(['افتح المحفظة', 'Open wallet'])}</a></div></div>
      </section>
      ${sent.length ? html`<section class="p-card"><h2>${T(['آخر الدعوات', 'Recent invites'])}</h2><ul class="mini">${sent.map(i => html`<li><span dir="ltr">${i.wallet}</span><span>${bName(i.details.branch)}${sep()}${T(ZONES[i.details.zone].short)}</span><span class="st ${i.status === 'accepted' ? 'approved' : 'new'}">${i.status === 'accepted' ? T(['قُبلت', 'Accepted']) : T(['مرسلة', 'Sent'])}</span><small class="muted">${T(co.nameOf(i.host))}</small></li>`)}</ul></section>` : ''}`;
  }

  /* ---------- اللوحة ---------- */
  function vDash() {
    const s = S(), now = Date.now(), day0 = new Date().setHours(0, 0, 0, 0);
    const today = s.log.filter(l => l.t >= day0);
    // "داخل" = حارس أكد الدخول وما فيه خروج. بعد انتهاء التصريح بدون خروج = غير مؤكد (ما نفترض إنه طلع)
    const inside = s.passes.filter(p => shownPresence(p, now) === PRESENCE.inside);
    const unknown = s.passes.filter(p => shownPresence(p, now) === PRESENCE.unknown);
    const isOk = l => l.kind === 'entry' || l.kind === 'exit';
    const isBad = l => l.kind === 'deny' || l.kind === 'mismatch';
    const log = s.log.filter(l => (U.fBranch === 'all' || l.branch === U.fBranch) && (U.fRes === 'all' || (U.fRes === 'ok' ? isOk(l) : isBad(l))));
    const gateName = id => { const g = s.gates.find(x => x.id === id); return g ? bName(g.branch) + ' · ' + T(['بوابة {n}', 'Gate {n}'], { n: fmtNum(g.n) }) : id || '—'; };
    const passOf = id => s.passes.find(p => p.jti === id);
    const canRevoke = co.can('revoke');
    const purgeAt = Math.min(...s.passes.filter(p => p.name).map(p => p.nameExp * 1000), Infinity);
    return html`<header class="p-h"><div><h1>${T(['لوحة الزيارات', 'Visits dashboard'])}</h1><p class="muted">${T(['مين دخل، ووين، ومتى. بدون أي صورة هوية.', 'Who entered, where and when. Without a single ID photo.'])}</p></div>
      <button class="btn ghost" data-a="csv" type="button">${icon('download', 18)}${T(['صدّر سجل التدقيق', 'Export audit log'])}</button></header>
      <section class="kpis">
        <div class="kpi hero"><b>${fmtNum(inside.length)}</b><span>${T(['داخل المبنى (مؤكد)', 'Inside (confirmed)'])}</span></div>
        <div class="kpi ${unknown.length ? 'warn' : ''}"><b>${fmtNum(unknown.length)}</b><span>${T(['حالتهم غير مؤكدة', 'Status unknown'])}</span></div>
        <div class="kpi"><b>${fmtNum(today.filter(l => l.kind === 'entry').length)}</b><span>${T(['دخول اليوم', 'Entries today'])}</span></div>
        <div class="kpi"><b>${fmtNum(today.filter(isBad).length)}</b><span>${T(['مرفوض أو غير مطابق', 'Denied or mismatched'])}</span></div>
      </section>
      <p class="small muted evac">${icon('info', 14)}${T(['القائمة تعتمد على تأكيد الحارس للدخول والخروج. هي مساعدة وقت الإخلاء، وما تغني عن إجراءات السلامة المعتمدة في المبنى.', 'This list relies on guard-confirmed entries and exits. It helps during an evacuation but does not replace the building’s approved safety procedures.'])}</p>
      <section class="p-card">
        <div class="row between wrap"><h2>${T(['سجل البوابات', 'Gate log'])}</h2>
          <div class="row wrap filters">
            <select data-c="fBranch" aria-label="${T(['الفرع', 'Branch'])}"><option value="all">${T(['كل الفروع', 'All branches'])}</option>${Object.keys(BRANCHES).map(b => html`<option value="${b}" ${U.fBranch === b ? raw('selected') : ''}>${bName(b)}</option>`)}</select>
            <select data-c="fRes" aria-label="${T(['النتيجة', 'Result'])}"><option value="all">${T(['كل الأحداث', 'All events'])}</option><option value="ok" ${U.fRes === 'ok' ? raw('selected') : ''}>${T(['دخول وخروج', 'Entries and exits'])}</option><option value="bad" ${U.fRes === 'bad' ? raw('selected') : ''}>${T(['مرفوض', 'Denied'])}</option></select>
          </div></div>
        ${log.length ? html`<div class="tblwrap"><table class="log"><thead><tr><th>${T(['الوقت', 'Time'])}</th><th>${T(['البوابة', 'Gate'])}</th><th>${T(['التصريح', 'Pass'])}</th><th>${T(['الزائر', 'Visitor'])}</th><th>${T(['الحدث', 'Event'])}</th></tr></thead><tbody>
          ${log.slice(0, 80).map(l => { const p = l.jti ? passOf(l.jti) : null; return html`<tr><td class="num">${fmtTime(l.t)}</td><td>${gateName(l.gid)}</td><td dir="ltr" class="mono">${l.jti || '—'}</td><td>${p?.name ? p.name : p?.purged ? html`<span class="muted">${T(['محذوف', 'Deleted'])}</span>` : html`<span class="muted">—</span>`}</td><td><span class="st ${EV_TONE[l.kind] || 'new'}">${T(EVENTS[l.kind] || [l.kind, l.kind])}</span>${l.reason && l.kind === 'deny' ? html` <small class="muted">${T(DENY_SHORT[l.reason] || [l.reason, l.reason])}${l.atConfirm ? T([' (لحظة التأكيد)', ' (at confirmation)']) : ''}</small>` : ''}${l.kind === 'void' ? html` <small class="muted">${l.crossed === 'no' ? T(['ما عبر', 'did not cross']) : T(['غير مؤكد', 'not sure'])}</small>` : ''}${l.offline ? html` <span class="st new">${T(['يدوي بدون اتصال', 'Manual, offline'])}</span>` : ''}${l.conflict ? html` <span class="st rejected">${T(['يحتاج مراجعة', 'Needs review'])}: ${T(DENY_SHORT[l.conflict] || [l.conflict, l.conflict])}</span>` : ''}</td></tr>`; })}
        </tbody></table></div>` : html`<p class="muted">${T(['ما فيه محاولات دخول بعد.', 'No entry attempts yet.'])}</p>`}
      </section>
      <section class="p-card">
        <h2>${T(['التصاريح الصادرة', 'Issued passes'])}</h2>
        ${s.passes.length ? html`<ul class="passlist">${s.passes.slice(0, 30).map(p => { const st = p.revoked ? 'revoked' : p.suspended ? 'suspended' : p.exp * 1000 < now ? 'expired' : 'active'; const pr = shownPresence(p, now); return html`<li>
          <span dir="ltr" class="mono">${p.jti}</span>
          <span><b>${p.name || html`<span class="muted">${T(['اسم محذوف', 'Name deleted'])}</span>`}</b><small class="muted">${T(VTYPES[p.vtype === 'contractor' ? 'c' : 'v'])}${sep()}${bName(p.branch)}${sep()}${T(ZONES[p.zone].short)}${p.sched ? T(['، متكرر', ', recurring']) : ''}${p.entry === 'single' ? T(['، لمرة وحدة', ', single entry']) : ''}${sep()}${T({ inside: ['داخل', 'inside'], outside: ['خارج', 'outside'], unknown: ['غير مؤكد', 'unknown'] }[pr])}</small></span>
          <span class="st ${st === 'active' ? 'approved' : 'rejected'}">${T({ active: ['ساري', 'Active'], revoked: ['ملغى', 'Revoked'], suspended: ['معلّق', 'Suspended'], expired: ['منتهي', 'Expired'] }[st])}</span>
          ${canRevoke && p.suspended ? html`<button class="btn ghost sm" data-a="unsuspend" data-id="${p.jti}" type="button">${T(['فك التعليق', 'Lift suspension'])}</button>`
            : canRevoke && st !== 'expired' ? html`<button class="btn ${p.revoked ? 'ghost' : 'danger'} sm" data-a="revoke" data-id="${p.jti}" data-on="${p.revoked ? '0' : '1'}" type="button">${p.revoked ? T(['أعد التفعيل', 'Restore']) : T(['ألغِ', 'Revoke'])}</button>` : html`<span></span>`}
        </li>`; })}</ul>` : html`<p class="muted">${T(['ما صدر أي تصريح بعد.', 'No passes issued yet.'])}</p>`}
      </section>
      <section class="p-card retention">
        <div>${icon('clock', 22)}</div>
        <div><h2>${T(['الأسماء تنحذف تلقائيًا بعد 30 يوم', 'Names are deleted automatically after 30 days'])}</h2>
        <p class="muted">${isFinite(purgeAt) ? T(['أقرب حذف: {d}. بعدها يبقى رقم التصريح ونتيجة الدخول فقط.', 'Next deletion: {d}. After that, only the pass number and result remain.'], { d: fmtShortDay(purgeAt - s.skewDays * 864e5) }) : T(['ما فيه أسماء محفوظة الحين.', 'No names are stored right now.'])}</p>
        ${co.can('users') ? html`<button class="btn ghost sm" data-a="travel" type="button">${T(['جرّب: قدّم الزمن 31 يوم', 'Try it: jump 31 days ahead'])}</button>` : ''}</div>
      </section>`;
  }

  /* ---------- أجهزة البوابات ---------- */
  function vGates() {
    const s = S();
    const branches = Object.keys(BRANCHES).filter(b => co.can('gates', { branch: b }));
    if (!branches.includes(U.pairBranch)) U.pairBranch = branches[0];
    const pr = U.pairing && U.pairing.exp > Date.now() && !s.pairings[U.pairing.pid]?.used ? U.pairing : null;
    return html`<header class="p-h"><div><h1>${T(['أجهزة البوابات', 'Gate devices'])}</h1><p class="muted">${T(['أي جهاز ما ينقبل كبوابة إلا برمز تسجيل منك. الرمز لمرة وحدة ويعيش 10 دقائق، وما يمر على المُرحّل.', 'No device can act as a gate without a registration code from you. The code works once, lives 10 minutes, and never passes through the relay.'])}</p></div></header>
      <section class="p-card">
        <h2>${T(['سجّل بوابة جديدة', 'Register a new gate'])}</h2>
        <form class="row wrap" data-form="pair">
          <label class="field sm">${T(['الفرع', 'Branch'])}<select name="pbranch">${branches.map(b => html`<option value="${b}" ${U.pairBranch === b ? raw('selected') : ''}>${bName(b)}</option>`)}</select></label>
          <button class="btn solid" type="submit">${icon('plus', 18)}${T(['أنشئ رمز تسجيل', 'Create registration code'])}</button>
        </form>
        ${pr ? html`<div class="pairbox">
          <div class="join-qr">${qrSvg(pairLink(pr), { ecc: 'M', size: 190 })}</div>
          <div>
            <p><b>${T(['امسح هذا الرمز بجهاز البوابة في {b}', 'Scan this with the gate device at {b}'], { b: bName(pr.branch) })}</b></p>
            <p class="small muted">${T(['ينتهي الساعة {t}. لا تصوّره ولا ترسله في محادثة: أي أحد يمسحه قبل جهازك يصير بوابة.', 'Expires at {t}. Do not photograph it or send it in a chat: whoever scans it first becomes a gate.'], { t: fmtTime(pr.exp) })}</p>
            <div class="row wrap"><button class="btn ghost sm" data-a="copyPair" type="button">${icon('copy', 16)}${T(['انسخ الرابط', 'Copy link'])}</button><a class="btn ghost sm" data-pairlink href="${pairLink(pr)}" target="_blank" rel="noopener">${icon('gate', 16)}${T(['افتحه في تبويب', 'Open in a tab'])}</a></div>
          </div>
        </div>` : ''}
      </section>
      <section class="p-card">
        <h2>${T(['البوابات المسجّلة', 'Registered gates'])}</h2>
        ${s.gates.length ? html`<div class="tblwrap"><table class="emps"><thead><tr><th>${T(['البوابة', 'Gate'])}</th><th>${T(['المعرّف', 'ID'])}</th><th>${T(['سُجّلت', 'Registered'])}</th><th>${T(['بواسطة', 'By'])}</th><th>${T(['مفعّلة', 'Active'])}</th></tr></thead><tbody>
          ${s.gates.map(g => html`<tr><td><b>${bName(g.branch)} · ${T(['بوابة {n}', 'Gate {n}'], { n: fmtNum(g.n) })}</b></td><td dir="ltr" class="mono">${g.id}</td><td>${fmtDayTime(g.pairedAt)}</td><td>${T(co.nameOf(g.pairedBy))}</td>
            <td><button type="button" class="switch ${g.active ? 'on' : ''}" role="switch" aria-checked="${g.active}" data-a="gateActive" data-id="${g.id}" ${co.can('gates', { branch: g.branch }) ? '' : raw('disabled')} aria-label="${T(['مفعّلة', 'Active'])}"><i></i></button></td></tr>`)}
        </tbody></table></div>` : html`<p class="muted">${T(['ما فيه بوابات مسجّلة بعد.', 'No gates registered yet.'])}</p>`}
      </section>`;
  }

  /* ---------- الصلاحيات ---------- */
  function vAccess() {
    const s = S();
    return html`<header class="p-h"><div><h1>${T(['الموظفين والصلاحيات', 'Staff and access'])}</h1><p class="muted">${T(['كل موظف يشوف ويسوي اللي يخص دوره وفرعه فقط.', 'Each employee sees and does only what their role and branch allow.'])}</p></div>
      <button class="btn solid" data-a="addOpen" type="button">${icon('plus', 18)}${T(['أضف موظف', 'Add employee'])}</button></header>
      ${U.addOpen ? html`<form class="p-card addemp" data-form="addemp"><div class="row wrap"><label class="field">${T(['الاسم', 'Name'])}<input name="name" required maxlength="40"></label><label class="field">${T(['الدور', 'Role'])}<select name="role">${Object.entries(ROLES).filter(([k]) => k !== 'admin').map(([k, r]) => html`<option value="${k}">${T(r.name)}</option>`)}</select></label></div><button class="btn solid" type="submit">${T(['أضف', 'Add'])}</button></form>` : ''}
      <section class="p-card">
        <div class="tblwrap"><table class="emps"><thead><tr><th>${T(['الموظف', 'Employee'])}</th><th>${T(['الدور', 'Role'])}</th><th>${T(['الفروع', 'Branches'])}</th><th>${T(['الأماكن', 'Areas'])}</th><th>${T(['مفعّل', 'Active'])}</th></tr></thead><tbody>
          ${s.employees.map(e => html`<tr data-emp="${e.id}">
            <td><span class="avatar">${T(e.name).trim()[0]}</span><b>${T(e.name)}</b></td>
            <td><select data-c="role" data-id="${e.id}" ${e.id === 'e1' ? raw('disabled') : ''} aria-label="${T(['الدور', 'Role'])}">${Object.entries(ROLES).map(([k, r]) => html`<option value="${k}" ${e.role === k ? raw('selected') : ''}>${T(r.name)}</option>`)}</select></td>
            <td><div class="toggles">${Object.keys(BRANCHES).map(b => html`<button type="button" class="tog ${e.branches.includes(b) ? 'on' : ''}" data-a="togB" data-id="${e.id}" data-v="${b}" aria-pressed="${e.branches.includes(b)}" ${e.id === 'e1' ? raw('disabled') : ''}>${T(BRANCHES[b].name).replace(/^فرع /, '')}</button>`)}</div></td>
            <td><div class="toggles">${Object.keys(ZONES).map(z => html`<button type="button" class="tog ${e.zones.includes(z) ? 'on' : ''}" data-a="togZ" data-id="${e.id}" data-v="${z}" aria-pressed="${e.zones.includes(z)}" ${e.id === 'e1' ? raw('disabled') : ''}>${T(ZONES[z].short)}</button>`)}</div></td>
            <td><button type="button" class="switch ${e.active ? 'on' : ''}" role="switch" aria-checked="${e.active}" data-a="togActive" data-id="${e.id}" ${e.id === 'e1' ? raw('disabled') : ''} aria-label="${T(['مفعّل', 'Active'])}"><i></i></button></td>
          </tr>`)}
        </tbody></table></div>
      </section>
      <section class="p-card">
        <h2>${T(['وش يقدر يسوي كل دور', 'What each role can do'])}</h2>
        <div class="tblwrap"><table class="matrix"><thead><tr><th></th>${Object.values(PERM_NAMES).map(p => html`<th>${T(p)}</th>`)}</tr></thead><tbody>
          ${Object.entries(ROLES).map(([k, r]) => html`<tr><th>${T(r.name)}</th>${Object.keys(PERM_NAMES).map(p => html`<td>${r.perms.includes(p) ? html`<span class="yes">${icon('check', 16)}</span>` : html`<span class="no">—</span>`}</td>`)}</tr>`)}
        </tbody></table></div>
      </section>
      <section class="p-card">
        <h2>${T(['سجل التغييرات', 'Change log'])}</h2>
        ${s.audit.length ? html`<ul class="audit">${s.audit.slice(0, 25).map(a => html`<li class="${a.action === 'denied' ? 'bad' : ''}"><small class="muted">${fmtDayTime(a.t)}</small><span><b>${T(co.nameOf(a.by))}</b> ${T(ACTIONS[a.action] || [a.action, a.action], { ...a.detail, branch: a.detail?.branch ? bName(a.detail.branch) : '', perm: a.detail?.perm ? T(PERM_NAMES[a.detail.perm]) : '', id: a.detail?.id && s.employees.find(e => e.id === a.detail.id) ? T(co.nameOf(a.detail.id)) : a.detail?.id })}</span></li>`)}</ul>` : html`<p class="muted">${T(['ما فيه تغييرات بعد.', 'No changes yet.'])}</p>`}
      </section>`;
  }

  /* ---------- الرسم والأفعال ---------- */
  function render() {
    // نحفظ اختيار الموظف (المكان والمدة) قبل إعادة الرسم، عشان تغيير الشروط ما يمسحه
    const df = root.querySelector('[data-form="approve"]');
    if (df) U.dec[df.dataset.id] = { zone: val(df, 'zone'), dur: val(df, 'dur') };
    const y = root.querySelector('.p-main')?.scrollTop || 0;
    root.innerHTML = String(view());
    const m = root.querySelector('.p-main'); if (m) m.scrollTop = y;
    for (const id of [U.open]) if (id) U.revealed.add(id);
  }
  function emp(id) { return S().employees.find(e => e.id === id); }
  function patchEmp(id, fn) {
    const e = JSON.parse(JSON.stringify(emp(id))); // بيانات عادية، ويشتغل على Safari 15.0
    fn(e);
    if (!e.branches.length || !e.zones.length) { toast(T(['لازم فرع ومكان واحد على الأقل', 'At least one branch and area is required']), 'bad'); return; }
    const r = co.upsertEmployee(e);
    if (!r.ok) toast(T(['ما تقدر تسوي هذا التغيير', 'That change is not allowed']), 'bad');
  }
  const durOf = v => v === 'rec' ? { durH: 0, sched: { d: [0, 1, 2, 3, 4], f: '08:00', u: '16:00' }, weeks: 4 } : { durH: +v };

  const actions = {
    page: a => { U.page = a.dataset.to; vt(render); },
    openReq: a => { U.open = U.open === a.dataset.id ? null : a.dataset.id; U.rejecting = null; render(); },
    approveAll: async () => { const n = await co.approveAllValid(r => r.purpose === 'maint' && co.can('approve', { branch: r.branch, zone: 'ZS' }) ? 'ZS' : 'Z7', 2); toast(T(['تم قبول {n} طلب', '{n} requests approved'], { n: fmtNum(n) }), 'ok'); },
    return: a => { const r = S().requests.find(x => x.id === a.dataset.id); const f = co.policyFails(r)[0]; co.decide(a.dataset.id, 'returned', f); emit('decided', { status: 'returned' }); },
    rejectOpen: a => { U.rejecting = a.dataset.id; render(); },
    reject: a => { co.decide(a.dataset.id, 'rejected', REJECT_REASONS[+a.dataset.i]); U.rejecting = null; emit('decided', { status: 'rejected' }); },
    tpl: a => { const t = TEMPLATES[a.dataset.k]; U.tpl = a.dataset.k; readInvite(); Object.assign(U.inv, { vtype: t.vtype, zone: t.zone, purpose: t.purpose, dur: t.dur, entry: t.entry }); render(); },
    pickWallet: a => { readInvite(); U.inv.wallet = a.dataset.w; render(); },
    unsuspend: a => { const r = co.unsuspend(a.dataset.id); if (r.ok) toast(T(['انفك التعليق', 'Suspension lifted']), 'ok'); },
    gateActive: a => { const g = S().gates.find(x => x.id === a.dataset.id); if (g) co.setGateActive(g.id, !g.active); },
    copyJoin: async () => { try { await navigator.clipboard.writeText(joinLink()); toast(T(['انتسخ الرابط', 'Link copied']), 'ok'); } catch (e) {} },
    copyPair: async () => { try { await navigator.clipboard.writeText(pairLink(U.pairing)); toast(T(['انتسخ الرابط', 'Link copied']), 'ok'); } catch (e) {} },
    revoke: async a => { const r = await co.revoke(a.dataset.id, a.dataset.on === '1'); if (r.ok) toast(a.dataset.on === '1' ? T(['انلغى التصريح، والبوابات توصلها القائمة الجديدة', 'Pass revoked; gates receive the new list']) : T(['رجع التصريح ساري', 'Pass restored']), a.dataset.on === '1' ? 'bad' : 'ok'); },
    csv: () => {
      const s = S();
      const rows = [['time', 'branch', 'gate', 'pass', 'visitor', 'event', 'reason', 'offline', 'conflict', 'verify_ms']].concat(s.log.map(l => [new Date(l.t).toISOString(), l.branch || '', l.gid || '', l.jti || '', (l.jti && s.passes.find(p => p.jti === l.jti)?.name) || '', l.kind, l.reason || l.crossed || '', l.offline ? 'yes' : '', l.conflict || '', l.ms ?? '']));
      const csv = '﻿' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'rawasi-gate-log.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    travel: () => { const n = co.timeTravel(31); toast(T(['انحذف {n} اسم. رقم التصريح والنتيجة باقيين.', '{n} names deleted. Pass numbers and results remain.'], { n: fmtNum(n) }), 'ok'); },
    addOpen: () => { U.addOpen = !U.addOpen; render(); },
    togB: a => patchEmp(a.dataset.id, e => { e.branches = e.branches.includes(a.dataset.v) ? e.branches.filter(x => x !== a.dataset.v) : [...e.branches, a.dataset.v]; }),
    togZ: a => patchEmp(a.dataset.id, e => { e.zones = e.zones.includes(a.dataset.v) ? e.zones.filter(x => x !== a.dataset.v) : [...e.zones, a.dataset.v]; }),
    togActive: a => patchEmp(a.dataset.id, e => { e.active = !e.active; }),
    lang: () => setLang(lang() === 'ar' ? 'en' : 'ar'),
    lens: () => setLens(!lensOn())
  };
  function readInvite() {
    const f = root.querySelector('[data-form="invite"]');
    if (!f) return;
    const fd = new FormData(f);
    Object.assign(U.inv, {
      wallet: (fd.get('wallet') || '').toString().toUpperCase().trim(), vtype: fd.get('vtype') || U.inv.vtype, branch: fd.get('branch') || U.inv.branch,
      zone: fd.get('zone') || U.inv.zone, dur: fd.get('dur') || U.inv.dur
    });
    if (fd.has('from')) Object.assign(U.inv, { days: fd.getAll('day').map(Number), from: fd.get('from'), to: fd.get('to'), weeks: +fd.get('weeks') || 4 });
  }

  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (a && root.contains(a) && actions[a.dataset.a]) { e.preventDefault(); actions[a.dataset.a](a); }
  });
  root.addEventListener('change', e => {
    const c = e.target.dataset.c;
    if (c === 'actor') { co.setActor(e.target.value); toast(T(['دخلت باسم {n}', 'Signed in as {n}'], { n: T(emp(e.target.value).name) }), 'info'); }
    if (c === 'policy') co.setPolicy(e.target.dataset.k, e.target.checked);
    if (c === 'fBranch') { U.fBranch = e.target.value; render(); }
    if (c === 'fRes') { U.fRes = e.target.value; render(); }
    if (c === 'role') patchEmp(e.target.dataset.id, x => { x.role = e.target.value; });
    if (e.target.closest('[data-form="invite"]') && ['vtype', 'branch', 'dur'].includes(e.target.name)) { readInvite(); render(); }
  });
  root.addEventListener('submit', async e => {
    const f = e.target;
    e.preventDefault();
    if (f.dataset.form === 'approve') {
      const btn = f.querySelector('[type="submit"]'); btn.disabled = true;
      const r = await co.approve(f.dataset.id, { zone: val(f, 'zone'), ...durOf(val(f, 'dur')) });
      if (r.ok) { toast(T(['صدر التصريح {p} ووصل لمحفظة الزائر', 'Pass {p} issued and sent to the visitor'], { p: r.jti }), 'ok'); emit('decided', { status: 'approved', jti: r.jti }); }
      else { btn.disabled = false; toast(T(['ما تقدر تقبل هذا الطلب', 'You cannot approve this request']), 'bad'); }
    }
    if (f.dataset.form === 'invite') {
      readInvite();
      const i = U.inv;
      if (!/^ZP-[A-Z0-9]{4}$/.test(i.wallet)) { toast(T(['اكتب رمز المحفظة بالشكل ZP-XXXX', 'Enter the wallet code as ZP-XXXX']), 'bad'); return; }
      const extra = i.dur === 'rec' ? { durH: 0, sched: { d: i.days.length ? i.days : [0, 1, 2, 3, 4], f: i.from, u: i.to }, weeks: i.weeks } : { durH: +i.dur };
      const r = co.invite({ wallet: i.wallet, vtype: i.vtype, branch: i.branch, zone: i.zone, purpose: i.purpose, entry: i.entry, ...extra });
      if (r.ok) { toast(T(['وصلت الدعوة لمحفظة {w}', 'Invite sent to {w}'], { w: i.wallet }), 'ok'); emit('invited', r); }
      else toast(T(['خارج صلاحيتك', 'Outside your access']), 'bad');
    }
    if (f.dataset.form === 'pair') {
      U.pairBranch = new FormData(f).get('pbranch');
      const r = await co.createPairing({ branch: U.pairBranch });
      if (r.ok) U.pairing = r; else toast(T(['خارج صلاحيتك', 'Outside your access']), 'bad');
      render();
    }
    if (f.dataset.form === 'addemp') {
      const fd = new FormData(f);
      const name = String(fd.get('name')).trim();
      if (!name) return;
      co.upsertEmployee({ name: [name, name], role: fd.get('role'), branches: ['RUH'], zones: ['Z7', 'ZL'] });
      U.addOpen = false;
      toast(T(['أُضيف {n}. حدد فروعه وأماكنه من الجدول.', '{n} added. Set their branches and areas in the table.'], { n: name }), 'ok');
    }
  });
  const offLang = onLang(render), offLens = onLensChange(render);
  render();

  return {
    co,
    /** للجولة والاختبارات: ينشئ رمز تسجيل بوابة باسم الموظف الحالي. */
    pairGate: branch => co.createPairing({ branch, quiet: true }), // تسجيل تلقائي للجولة والتجربة: بدون تنبيه
    show(page) { U.page = page; render(); },
    openLatest() { const r = S().requests.find(x => x.status === 'new'); if (r) { U.page = 'inbox'; U.open = r.id; render(); } return r; },
    async autoApprove() {
      const r = S().requests.find(x => x.status === 'new');
      if (!r) return null;
      U.page = 'inbox'; U.open = r.id; render();
      await sleep(2600);
      const res = await co.approve(r.id, { zone: r.purpose === 'maint' ? 'ZS' : 'Z7', durH: 9 });
      if (res.ok) toast(T(['صدر التصريح {p} ووصل لمحفظة الزائر', 'Pass {p} issued and sent to the visitor'], { p: res.jti }), 'ok');
      return res;
    },
    destroy() { offLang(); offLens(); bus.close(); }
  };
}
