// النسخة الشهرية التلقائية لفهرس الأرشيف (منطق نقي — يُختبر بـ node --test).
// الكرون يعمل يومياً (حد Vercel Hobby)، وينفّذ أول الشهر بتوقيت الرياض، ويكمل الأيام التالية
// إن لم تكتمل المزامنة في الأول. آمن للتكرار: لا يكرر ملف شهر موجود.

import { ARCHIVE_FOLDER } from "./driveIndex.mjs";
import { monthlyFileName } from "./archiveExport.mjs";

export const MONTHLY_FOLDER = [ARCHIVE_FOLDER, "فهارس شهرية"]; // <الجذر>/الأرشيف/فهارس شهرية
export const STATE_KEY = "archive_monthly"; // { done_month, pending_month, file:{id,name,link,rows,at}, last_error, history:[…] }
export const SYNC_GRACE_DAYS = 3; // بعدها يُولَّد الملف حتى لو لم تكتمل المزامنة (مع ملاحظة في الملخص)
const RIYADH_MS = 3 * 60 * 60 * 1000;

const riyadh = (d) => new Date(d.getTime() + RIYADH_MS); // قراءة الحقول بـ getUTC*
export const riyadhDay = (now = new Date()) => riyadh(now).getUTCDate();

// الشهر السابق بتوقيت الرياض: { key: "2026-10", year, month, from, to } (from/to بتوقيت UTC الفعلي)
export function previousMonth(now = new Date()) {
  const r = riyadh(now);
  let y = r.getUTCFullYear(), m = r.getUTCMonth(); // m = الشهر الحالي (0-based) → السابق = m-1
  if (m === 0) { y -= 1; m = 12; }
  return monthRange(y, m);
}

// حدود شهر (1-12) بتوقيت الرياض
export function monthRange(year, month) {
  const from = new Date(Date.UTC(year, month - 1, 1) - RIYADH_MS);
  const to = new Date(Date.UTC(year, month, 1) - RIYADH_MS - 1);
  const key = `${year}-${String(month).padStart(2, "0")}`;
  return { key, year, month, from: from.toISOString(), to: to.toISOString(), fileName: monthlyFileName(year, month),
    fromDate: `${key}-01`, toDate: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}

export function parseMonth(s) {
  const m = String(s || "").match(/^(\d{4})-(\d{2})$/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return monthRange(Number(m[1]), Number(m[2]));
}

/**
 * هل يعمل الكرون اليوم؟
 * @returns {{run:boolean, target?, reason:string}}
 */
export function decide(now, state = {}, { month } = {}) {
  if (month) {
    const t = parseMonth(month);
    return t ? { run: true, target: t, reason: "تشغيل يدوي لشهر محدد" } : { run: false, reason: "صيغة الشهر غير صحيحة (YYYY-MM)." };
  }
  const target = previousMonth(now);
  if (state.done_month === target.key) return { run: false, target, reason: `نسخة ${target.key} موجودة مسبقاً.` };
  if (riyadhDay(now) === 1) return { run: true, target, reason: "أول الشهر" };
  if (state.pending_month === target.key) return { run: true, target, reason: "إكمال نسخة لم تكتمل أول الشهر" };
  return { run: false, target, reason: "ليس أول الشهر." };
}

// هل نولّد الملف رغم عدم اكتمال المزامنة؟ (بعد مهلة أيام من بداية الشهر)
export const pastGrace = (now) => riyadhDay(now) > SYNC_GRACE_DAYS;

// صفوف الشهر: ما رُفع خلاله أو حُذف خلاله
export function monthRows(rows, target) {
  const inRange = (iso) => { const t = Date.parse(iso || ""); return t >= Date.parse(target.from) && t <= Date.parse(target.to); };
  return (rows || []).filter((r) => inRange(r.uploaded_at) || (r.status === "deleted" && inRange(r.deleted_at)));
}
