// قاعدة ترتيب الملفات في Google Drive (نفسها للمحاكاة وللربط الحقيقي):
//   <المجلد الرئيسي> / <المشروع> / <التصنيف> / الملف
//   <المجلد الرئيسي> / <المشروع> / المهام / <اسم المهمة> / الملف
// الثوابت واستنتاج المشروع/التصنيف من المسار في lib/driveIndex.mjs (مشتركة مع الخادم وفهرس الأرشيف)

import { TASKS_FOLDER } from "./driveIndex.mjs";
export { DRIVE_CATEGORIES, TASKS_FOLDER, FINANCE_CATEGORIES } from "./driveIndex.mjs";

// أسماء المجلدات لا تقبل «/» في Drive (نستبدلها حتى لا تنكسر المسارات)
const clean = (s) => String(s || "").replace(/[\\/]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "بدون اسم";

// مسار المجلد الذي يُرفع إليه الملف
export function drivePathFor({ project, category, task }) {
  const base = [clean(project || "عام")];
  if (task) return [...base, TASKS_FOLDER, clean(task)];
  return [...base, clean(category || "أخرى")];
}
