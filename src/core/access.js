// سياسة الدخول: دالة نقية تقرر هل التصريح يسمح بالعبور الآن
// ----------------------------------------------------------------------------
// ليش دالة منفصلة؟
//   نفس القرار يتكرر في لحظتين: عند المسح (التفويض) وعند ضغط الحارس "دخل" (التأكيد).
//   لو تغيّر شي بينهم (إلغاء، تعليق، انتهاء الوقت، دخول من بوابة ثانية)، التأكيد لازم
//   يرفض. فالقرار في مكان واحد، ويُختبر لحاله بدون واجهة ولا شبكة.
//
// الدالة ما تلمس الحالة. اللي يناديها يطبّق النتيجة داخل قسم ذرّي (بدون await).
// ----------------------------------------------------------------------------
import { scheduleOk } from './creds.js';

/** مدة التفويض المؤقت بعد المسح: الحارس لازم يأكد خلالها (اقتراح أولي يُضبط ميدانيًا). */
export const AUTH_TTL_MS = 120e3;
/** المدة المسموحة لتصحيح تأكيد دخول خاطئ من البوابة نفسها. */
export const UNDO_MS = 10 * 60e3;

/** حالات تواجد الزائر داخل المنشأة. */
export const PRESENCE = { outside: 'outside', inside: 'inside', unknown: 'unknown' };

/** أسباب الرفض المركزية (تكمّل فحوص البوابة المحلية في creds.GATE_CHECKS). */
export const CENTRAL_REASONS = ['unknown', 'gate', 'revoked', 'suspended', 'branch', 'time', 'schedule', 'inside', 'used', 'not-inside', 'expired-auth', 'state'];

/**
 * @param {object|null} pass   سجل التصريح عند الشركة
 * @param {object} ctx
 * @param {{branch:string, active:boolean}} ctx.gate
 * @param {'in'|'out'} ctx.mode   دخول أو خروج
 * @param {number} ctx.nowMs
 * @returns {string|null} سبب الرفض، أو null لو مسموح
 */
export function checkPass(pass, { gate, mode, nowMs }) {
  if (!gate || !gate.active) return 'gate';
  if (!pass) return 'unknown';
  if (pass.revoked) return 'revoked';
  if (pass.suspended) return 'suspended';
  if (pass.branch !== gate.branch) return 'branch';
  const now = Math.floor(nowMs / 1000);
  if (mode === 'in') {
    if (now < pass.nbf || now > pass.exp) return 'time';
    if (!scheduleOk(pass.sched, nowMs)) return 'schedule';
    // منع الدخول المزدوج: لازم يطلع قبل ما يدخل مرة ثانية
    if (pass.presence === PRESENCE.inside) return 'inside';
    if (pass.entry === 'single' && (pass.entries || 0) >= 1) return 'used';
  } else {
    // الخروج مسموح حتى بعد انتهاء الوقت، لكن لازم يكون داخل أو حالته غير مؤكدة
    if (pass.presence === PRESENCE.outside) return 'not-inside';
  }
  return null;
}

/**
 * حالة التواجد كما تظهر في اللوحة: "داخل" بعد انتهاء التصريح بدون خروج مسجّل = غير مؤكد.
 * ما نفترض إن الشخص طلع لمجرد إن وقته انتهى.
 */
export function shownPresence(pass, nowMs) {
  const p = pass.presence || PRESENCE.outside;
  if (p === PRESENCE.inside && nowMs / 1000 > pass.exp) return PRESENCE.unknown;
  return p;
}
