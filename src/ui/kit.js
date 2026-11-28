// أدوات الواجهة المشتركة: القوالب، اللغة، التنسيق، الأيقونات، الصوت، العدسة التقنية، رمز QR، البصمة البصرية، بطاقة التصريح
import qrcode from 'qrcode-generator';
import { b64u } from '../core/crypto.js';

/* ---------- قوالب HTML آمنة ---------- */
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = s => new Raw(String(s ?? ''));
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : v === false || v == null ? '' : esc(v);
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += part(vals[i]) + strings[i + 1];
  return new Raw(out);
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const sleep = ms => new Promise(r => setTimeout(r, reducedMotion() ? Math.min(ms, 120) : ms));
export const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- اللغة ---------- */
let LANG = 'ar';
try { LANG = localStorage.getItem('zp.lang') || 'ar'; } catch (e) {}
/** sessionStorage آمن: بعض البيئات (إطار claude.ai، التصفح الخاص) ترمي خطأ عند الوصول له. */
export const session = {
  get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
};
const langFns = new Set();
export const lang = () => LANG;
export const isAr = () => LANG === 'ar';
export const sep = () => (LANG === 'ar' ? '، ' : ', ');
export function setLang(l) {
  LANG = l === 'en' ? 'en' : 'ar';
  try { localStorage.setItem('zp.lang', LANG); } catch (e) {}
  applyLang();
  langFns.forEach(f => f(LANG));
}
export function applyLang() {
  document.documentElement.lang = LANG;
  document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
}
export const onLang = fn => { langFns.add(fn); return () => langFns.delete(fn); };
// T(['نص','text'], {x}) أو T('نص ثابت')
export function T(pair, vars) {
  let s = Array.isArray(pair) ? (LANG === 'ar' ? pair[0] : pair[1] ?? pair[0]) : String(pair ?? '');
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  return s;
}

/* ---------- التنسيق ---------- */
const loc = () => (LANG === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB');
export const fmtTime = t => new Date(t).toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit' });
export const fmtDay = t => new Date(t).toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' });
export const fmtShortDay = t => new Date(t).toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
export const fmtDayTime = t => new Date(t).toLocaleString(loc(), { weekday: 'short', hour: 'numeric', minute: '2-digit' });
export const fmtNum = n => new Intl.NumberFormat(loc()).format(n);
export const weekdayName = d => new Date(2026, 9, 11 + d).toLocaleDateString(loc(), { weekday: 'short' }); // 11 أكتوبر 2026 = أحد
export function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return T(['{n} دقيقة', '{n} min'], { n: fmtNum(m) });
  const h = Math.round(m / 6) / 10;
  if (h < 24) return T(['{n} ساعة', '{n} h'], { n: fmtNum(h) });
  return T(['{n} يوم', '{n} days'], { n: fmtNum(Math.round(h / 24)) });
}
export function fmtAgo(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 10) return T(['الحين', 'just now']);
  if (s < 60) return T(['قبل {n} ثانية', '{n}s ago'], { n: fmtNum(s) });
  if (s < 3600) return T(['قبل {n} دقيقة', '{n} min ago'], { n: fmtNum(Math.round(s / 60)) });
  return fmtTime(t);
}

/* ---------- بيانات العرض ---------- */
export const COMPANY = { id: 'rawasi', name: ['مجموعة رواسي', 'Rawasi Group'], mark: ['ر', 'R'] };
export const BRANCHES = {
  RUH: { name: ['فرع الرياض', 'Riyadh branch'], sub: ['المقر الرئيسي، طريق الملك فهد', 'Head office, King Fahd Rd'] },
  JED: { name: ['فرع جدة', 'Jeddah branch'], sub: ['طريق الملك عبدالعزيز', 'King Abdulaziz Rd'] },
  DMM: { name: ['فرع الدمام', 'Dammam branch'], sub: ['حي الشاطئ', 'Al Shati district'] }
};
export const ZONES = {
  Z7: { name: ['قاعة الاجتماعات، الدور 7', 'Meeting hall, floor 7'], short: ['قاعة الاجتماعات', 'Meeting hall'] },
  ZS: { name: ['غرفة الخوادم', 'Server room'], short: ['غرفة الخوادم', 'Server room'] },
  ZL: { name: ['الاستقبال فقط', 'Reception only'], short: ['الاستقبال', 'Reception'] }
};
export const VTYPES = { v: ['زائر', 'Visitor'], c: ['مقاول', 'Contractor'] };
export const PURPOSES = { meet: ['اجتماع', 'Meeting'], maint: ['صيانة', 'Maintenance'], deliv: ['توصيل', 'Delivery'] };
export const PERSON = { fullName: ['خالد سعد العمري', 'Khalid Saad Alomari'], firstName: ['خالد', 'Khalid'], idNumber: '1000000000', birthDate: '1995-01-01' };
export const JOB = { employer: ['شركة التكييف المتحدة', 'United AC Co.'], role: ['فني صيانة', 'Maintenance technician'], employeeNo: 'UA-4471' };
export const bName = k => T(BRANCHES[k]?.name || k);
export const zName = k => T(ZONES[k]?.name || ['كل الأدوار', 'All floors']);

/* ---------- الأيقونات (خط 1٫75) ---------- */
const P = {
  phone: '<rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M10.5 18.5h3"/>',
  building: '<path d="M4 21V7l8-4 8 4v14"/><path d="M9 21v-5h6v5M8 10h2M14 10h2M8 13h2M14 13h2"/>',
  gate: '<path d="M4 21V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16"/><path d="M8 8h3v3H8zM13 13h3v3h-3zM13 8h3M8 13v3"/>',
  chart: '<path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M17.5 13.6A5.5 5.5 0 0 1 20.5 19"/>',
  inbox: '<path d="M4 13l2.5-7h11L20 13v6H4z"/><path d="M4 13h4.5l1 2h5l1-2H20"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z"/>',
  shieldok: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  key: '<circle cx="8" cy="14" r="4"/><path d="M11 11l8-8M16 6l2.5 2.5M14 8l2 2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M4 4l16 16M10 6a9.6 9.6 0 0 1 2-.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.6 7.6C4 9.4 2.5 12 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4-1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z"/><path d="M14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M4 12h16"/>',
  fingerprint: '<path d="M7 11a5 5 0 0 1 10 0v1.5M12 11v3.5c0 2.5-1 4.5-2.5 6M9.5 11v2.5c0 1.8-.4 3.3-1.2 4.5M14.5 12.5c0 3-.5 5.5-1.6 7.5M17 15.5c-.2 1.6-.6 3-1.1 4.2M4.5 15A8 8 0 0 1 4 11a8 8 0 0 1 14.6-4.5M19.7 9.5c.2.8.3 1.6.3 2.5"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  receipt: '<path d="M6 3h12v18l-2.5-1.5L13 21l-2.5-1.5L8 21l-2-1.5z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M21.5 12h-3M5.5 12h-3M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1M18.7 18.7l-2.1-2.1M7.4 7.4L5.3 5.3"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  next: '<path d="M6 5.5v13l9-6.5zM18 5v14"/>',
  reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>',
  wifi: '<path d="M3 9a13 13 0 0 1 18 0M6 12.5a8.5 8.5 0 0 1 12 0M9 16a4 4 0 0 1 6 0"/><circle cx="12" cy="19" r=".8"/>',
  wifioff: '<path d="M4 4l16 16M3 9a13 13 0 0 1 4.5-2.8M11 5.6A13 13 0 0 1 21 9M6 12.5a8.5 8.5 0 0 1 4-2.2M14.8 10.8A8.5 8.5 0 0 1 18 12.5M9 16a4 4 0 0 1 6 0"/>',
  lens: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5M8 10.5h5M10.5 8v5"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  repeat: '<path d="M4.5 11V9.5A3.5 3.5 0 0 1 8 6h11l-3-3M19.5 13v1.5A3.5 3.5 0 0 1 16 18H5l3 3"/>',
  cam: '<path d="M4 8h3l1.5-2.5h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  layers: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.5v.5"/>',
  present: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20.5h8M7 8.5h6M7 11.5h10"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>'
};
export const icon = (name, size = 20, cls = '') =>
  raw(`<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`);

export const MARK = (s = 28) => raw(`<svg class="mark" width="${s}" height="${s}" viewBox="0 0 200 200" aria-hidden="true"><ellipse cx="100" cy="100" rx="52" ry="70" fill="none" stroke="currentColor" stroke-width="24"/><line x1="68" y1="148" x2="132" y2="52" stroke="var(--acc-hi)" stroke-width="15" stroke-linecap="round"/></svg>`);

/* ---------- الصوت والاهتزاز ---------- */
let actx = null;
let muted = false;
try { muted = localStorage.getItem('zp.mute') === '1'; } catch (e) {}
export const isMuted = () => muted;
export function setMuted(m) { muted = m; try { localStorage.setItem('zp.mute', m ? '1' : '0'); } catch (e) {} }
export function sound(kind) {
  if (muted) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t = actx.currentTime;
    const tone = (f, s, d, type = 'sine', g = 0.14) => {
      const o = actx.createOscillator(), v = actx.createGain();
      o.type = type; o.frequency.setValueAtTime(f, t + s);
      v.gain.setValueAtTime(0, t + s);
      v.gain.linearRampToValueAtTime(g, t + s + 0.012);
      v.gain.exponentialRampToValueAtTime(0.0001, t + s + d);
      o.connect(v).connect(actx.destination);
      o.start(t + s); o.stop(t + s + d + 0.02);
    };
    if (kind === 'ok') { tone(784, 0, 0.16); tone(1175, 0.11, 0.28); }
    else if (kind === 'bad') { tone(196, 0, 0.32, 'square', 0.08); tone(147, 0.16, 0.36, 'square', 0.08); }
    else if (kind === 'stamp') { tone(90, 0, 0.18, 'triangle', 0.3); tone(60, 0.02, 0.22, 'sine', 0.25); }
    else if (kind === 'tick') tone(1400, 0, 0.05, 'sine', 0.05);
    else if (kind === 'notify') { tone(988, 0, 0.12); tone(1319, 0.09, 0.2); }
  } catch (e) {}
}
export const vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

/* ---------- تنبيهات ---------- */
export function toast(msg, kind = 'info', ms = 3600) {
  let box = document.getElementById('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = String(html`${icon(kind === 'bad' ? 'x' : kind === 'ok' ? 'check' : 'bell', 18)}<span>${msg}</span>`);
  box.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

/* ---------- العدسة التقنية ---------- */
let LENS = false;
try { LENS = localStorage.getItem('zp.lens') === '1'; } catch (e) {}
const lensFns = new Set();
export const lensOn = () => LENS;
export function setLens(v) {
  LENS = !!v;
  try { localStorage.setItem('zp.lens', LENS ? '1' : '0'); } catch (e) {}
  document.documentElement.classList.toggle('lens', LENS);
  lensFns.forEach(f => f(LENS));
}
export const onLensChange = fn => { lensFns.add(fn); return () => lensFns.delete(fn); };

function hl(json) {
  return esc(json)
    .replace(/(&quot;[^&]*?&quot;)(\s*:)/g, '<span class="k">$1</span>$2')
    .replace(/:\s*(&quot;.*?&quot;)/g, ': <span class="s">$1</span>')
    .replace(/:\s*(-?\d[\d.e+]*|true|false|null)/g, ': <span class="n">$1</span>');
}
// كتلة تقنية تظهر فقط لما العدسة مفعّلة
export function lensBlock(title, obj, note) {
  if (!LENS) return raw('');
  const body = typeof obj === 'string' ? esc(obj) : hl(JSON.stringify(obj, null, 2));
  return html`<details class="lensbox" open><summary>${icon('lens', 15)}<span>${title}</span></summary>${note ? html`<p class="lensnote">${note}</p>` : ''}<pre dir="ltr">${raw(body)}</pre></details>`;
}
export const short = (s, n = 18) => (s && s.length > n * 2 + 1 ? s.slice(0, n) + '…' + s.slice(-6) : s);
export function decodeJws(jws) {
  try { const [h, p, s] = jws.split('.'); return { header: b64u.decJSON(h), payload: b64u.decJSON(p), signature: short(s, 14) }; } catch (e) { return null; }
}

/* ---------- إعادة الرسم بدون ما نضيّع كتابة المستخدم ---------- */
const NON_TEXT = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image']);
/** هل المستخدم يكتب الحين في حقل داخل root؟ (نص، رقم، وقت، منطقة نص، قائمة) */
export function isTyping(root) {
  const a = document.activeElement;
  if (!a || !root.contains(a)) return false;
  if (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
  return a.tagName === 'INPUT' && !NON_TEXT.has(a.type);
}
/**
 * يغلّف دالة رسم للتحديثات اللي تجي من برّا (رسالة من جهاز ثاني، مؤقت دوري):
 * لو المستخدم يكتب، نأجّل الرسم لين يطلع من الحقول، بدل ما نمسح كتابته ونطلّعه من الحقل.
 * ضغطات المستخدم نفسه ترسم مباشرة كالعادة.
 * @param {Element} root
 * @param {() => void} render
 */
export function deferWhileTyping(root, render) {
  let waiting = false;
  const onOut = () => setTimeout(() => {
    if (isTyping(root)) return; // انتقل لحقل ثاني في نفس الشاشة: نكمّل الانتظار
    waiting = false;
    root.removeEventListener('focusout', onOut);
    render();
  }, 0);
  return () => {
    if (!isTyping(root)) return render();
    if (waiting) return;
    waiting = true;
    root.addEventListener('focusout', onOut);
  };
}

/* ---------- الانتقالات ---------- */
export function vt(fn) {
  if (document.startViewTransition && !reducedMotion()) document.startViewTransition(fn);
  else fn();
}

/* ---------- رمز QR (SVG حاد) ---------- */
export function qrSvg(text, { ecc = 'L', size = 280, fg = '#111416', bg = '#ffffff' } = {}) {
  const q = qrcode(0, ecc);
  q.addData(text, 'Byte');
  q.make();
  const n = q.getModuleCount(), m = 2, total = n + m * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
  }
  return raw(`<svg class="qrsvg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`);
}

/* ---------- البصمة البصرية (خطوط أمان مشتقة من التوقيع) ---------- */
export function guilloche(seed, { w = 340, h = 210, cls = '' } = {}) {
  const bytes = typeof seed === 'string' ? Array.from(seed, c => c.charCodeAt(0)) : Array.from(seed || []);
  const b = i => (bytes[i % bytes.length] || 37) / 255;
  const paths = [];
  const cx = w * (0.8 + b(1) * 0.08), cy = h * (0.62 + b(2) * 0.12);
  for (let layer = 0; layer < 3; layer++) {
    const R = 70 + b(layer * 3) * 40 + layer * 18;
    const r = 7 + Math.round(b(layer * 3 + 1) * 9) + layer * 2;
    const d = 18 + b(layer * 3 + 2) * 46;
    const k = (R - r) / r;
    const steps = 900;
    let s = '';
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2 * r / gcd(Math.round(R), r);
      const x = cx + (R - r) * Math.cos(t) + d * Math.cos(k * t);
      const y = cy + (R - r) * Math.sin(t) - d * Math.sin(k * t);
      s += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    paths.push(`<path d="${s}" class="g${layer}"/>`);
  }
  // وردة في المركز
  const petals = 7 + Math.round(b(30) * 5), rr = 22 + b(31) * 10;
  let rose = '';
  for (let i = 0; i <= 720; i++) {
    const t = (i / 720) * Math.PI * 2, rad = rr * (0.55 + 0.45 * Math.cos(petals * t));
    rose += (i ? 'L' : 'M') + (cx + rad * Math.cos(t)).toFixed(1) + ' ' + (cy + rad * Math.sin(t)).toFixed(1);
  }
  paths.push(`<path d="${rose}" class="g0"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(rr * 0.3).toFixed(1)}" class="g2" fill="none"/>`);
  // موجات أفقية خلفية
  let waves = '';
  for (let j = 0; j < 9; j++) {
    const amp = 4 + b(10 + j) * 7, ph = b(20 + j) * 6, y0 = 18 + j * (h - 30) / 8;
    let s = '';
    for (let x = 0; x <= w; x += 6) s += (x ? 'L' : 'M') + x + ' ' + (y0 + Math.sin(x / (18 + j * 2) + ph) * amp).toFixed(1);
    waves += `<path d="${s}" class="gw"/>`;
  }
  return raw(`<svg class="guilloche ${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${waves}${paths.join('')}</svg>`);
}
function gcd(a, b) { return b ? gcd(b, a % b) : a; }

/* ---------- بطاقة التصريح ---------- */
// meta: { company, state: 'active'|'expired'|'revoked'|'suspended'|'upcoming', fresh, tampered, seed, holderNote }
export function passCard(c, meta = {}) {
  const st = meta.state || 'active';
  const stLabel = { active: ['ساري', 'Active'], expired: ['انتهى', 'Expired'], revoked: ['ملغى', 'Revoked'], suspended: ['معلّق', 'Suspended'], upcoming: ['قادم', 'Upcoming'] }[st];
  const sched = c.sc ? T(['متكرر: {d}، {f} إلى {u}', 'Recurring: {d}, {f}–{u}'], { d: c.sc.d.map(weekdayName).join(T(['، ', ', '])), f: c.sc.f, u: c.sc.u }) : '';
  return html`<article class="pass ${st} ${meta.fresh ? 'fresh' : ''} ${meta.tampered ? 'tampered' : ''}" data-tilt>
    ${guilloche(meta.seed || c.jti)}
    <span class="holo" aria-hidden="true"></span>
    <header class="pass-top">
      <div><p class="pass-kind">${T(['تصريح', 'Pass'])} ${T(VTYPES[c.t] || VTYPES.v)}</p><p class="pass-co">${T(COMPANY.name)}</p></div>
      <div class="seal" aria-label="${meta.tampered ? T(['الختم مكسور', 'Seal broken']) : T(['مختوم رقميًا', 'Digitally sealed'])}">
        <svg viewBox="0 0 100 100" aria-hidden="true"><defs><path id="sealc-${esc(c.jti)}" d="M50 50m-36 0a36 36 0 1 1 72 0a36 36 0 1 1-72 0"/></defs><circle cx="50" cy="50" r="46"/><circle cx="50" cy="50" r="30" class="in"/><text><textPath href="#sealc-${esc(c.jti)}" textLength="220">${T(['مختوم رقميًا • رواسي • ', 'SEALED • RAWASI • '])}</textPath></text></svg>
        <b dir="ltr">${(meta.sealCode || c.jti || '').slice(0, 4)}</b>
      </div>
    </header>
    <dl class="pass-grid">
      <div><dt>${T(['الفرع', 'Branch'])}</dt><dd>${bName(c.b)}</dd></div>
      <div><dt>${T(['المكان', 'Area'])}</dt><dd>${meta.tampered ? T(['كل الأدوار', 'All floors']) : zName(c.z)}</dd></div>
      <div><dt>${T(['الوقت', 'Time'])}</dt><dd class="num">${c.sc ? T(['{a} إلى {b}', '{a} – {b}'], { a: fmtShortDay(c.nbf * 1000), b: fmtShortDay(c.exp * 1000) }) : T(['{a} إلى {b}', '{a} – {b}'], { a: fmtTime(c.nbf * 1000), b: fmtTime(c.exp * 1000) })}</dd></div>
      <div><dt>${T(['رقم التصريح', 'Pass no.'])}</dt><dd dir="ltr" class="pid">${c.jti}</dd></div>
    </dl>
    ${sched ? html`<p class="pass-sched">${icon('repeat', 15)}${sched}</p>` : ''}
    ${c.e ? html`<p class="pass-escort">${icon('users', 15)}${T(['مرافقة إلزامية داخل المكان', 'Escort required inside'])}</p>` : ''}
    <footer class="pass-foot"><span class="state">${T(stLabel)}</span><span>${meta.holderNote || ''}</span></footer>
  </article>`;
}

// حركة الميلان: مؤشر على الكمبيوتر، وحساس الحركة على الجوال
export function attachTilt(root) {
  const cards = $$('[data-tilt]', root);
  if (!cards.length || reducedMotion()) return () => {};
  const set = (el, x, y) => {
    el.style.setProperty('--rx', (y * -7).toFixed(2) + 'deg');
    el.style.setProperty('--ry', (x * 9).toFixed(2) + 'deg');
    el.style.setProperty('--mx', (50 + x * 45).toFixed(1) + '%');
    el.style.setProperty('--my', (50 + y * 45).toFixed(1) + '%');
  };
  const move = e => {
    const el = e.currentTarget, r = el.getBoundingClientRect();
    set(el, (e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5);
  };
  const leave = e => set(e.currentTarget, 0, 0);
  cards.forEach(el => { el.addEventListener('pointermove', move); el.addEventListener('pointerleave', leave); });
  const orient = e => {
    if (e.gamma == null) return;
    const x = Math.max(-1, Math.min(1, e.gamma / 30)) / 2, y = Math.max(-1, Math.min(1, (e.beta - 45) / 30)) / 2;
    cards.forEach(el => set(el, x, y));
  };
  window.addEventListener('deviceorientation', orient);
  return () => window.removeEventListener('deviceorientation', orient);
}

// iOS يحتاج إذن للحساس
export async function askMotion() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission();
  } catch (e) {}
}

/* ---------- عناصر صغيرة ---------- */
export const chip = (label, kind = '') => html`<span class="chip ${kind}">${label}</span>`;
export function optGroup(name, items, current, { cls = '', disabled = () => false } = {}) {
  return html`<div class="opts ${cls}" role="radiogroup">${items.map(([v, label, sub]) => html`<label class="opt ${disabled(v) ? 'is-off' : ''}"><input type="radio" name="${name}" value="${v}" ${v === current ? raw('checked') : ''} ${disabled(v) ? raw('disabled') : ''}><span><b>${label}</b>${sub ? html`<small>${sub}</small>` : ''}</span></label>`)}</div>`;
}
export const val = (root, name) => root.querySelector(`input[name="${name}"]:checked`)?.value;
