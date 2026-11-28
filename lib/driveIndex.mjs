// فهرسة ملفات Google Drive: قواعد ترتيب المجلدات + استنتاج المشروع/التصنيف/المهمة من المسار.
// (تُستخدم في الواجهة عبر lib/drivePaths.js، وفي الخادم عند تسجيل الملف في الفهرس)
//   <المجلد الرئيسي> / <المشروع> / <التصنيف> / الملف
//   <المجلد الرئيسي> / <المشروع> / المهام / <اسم المهمة> / الملف

import { normName } from "./archiveIndex.mjs";

export const DRIVE_CATEGORIES = ["عقود", "تصاميم", "عروض", "تقارير", "فواتير", "محاضر", "تسجيلات", "أخرى"];
export const TASKS_FOLDER = "المهام";
export const FINANCE_CATEGORIES = ["فواتير"];
export const GENERAL_FOLDER = "عام";
export const ARCHIVE_FOLDER = "الأرشيف"; // <الجذر>/الأرشيف/فهارس شهرية (النسخ الشهرية للفهرس)

/**
 * @param {{id:string,name:string}[]} trail  المجلدات من تحت الجذر حتى المجلد الحاوي للملف (بالترتيب)
 * @param {{projectMap?:Record<string,string>, projects?:string[]}} ctx
 *   projectMap: ربط المشاريع بمجلداتها (app_settings.drive_map: { اسم المشروع: معرّف المجلد })
 *   projects:   أسماء المشاريع في النظام (لمطابقة اسم المجلد مع اختلاف النقاط/المسافات/الأحرف)
 * @returns {{project:string, category:string, task_title:string}}
 */
export function inferFromDriveTrail(trail = [], { projectMap = {}, projects = [] } = {}) {
  const segs = (trail || []).filter((t) => t && t.name);
  const out = { project: "", category: "", task_title: "" };
  if (!segs.length) return out;
  const [top, second, third] = segs;

  if (top.name !== GENERAL_FOLDER && top.name !== ARCHIVE_FOLDER) {
    const mapped = Object.keys(projectMap || {}).find((p) => projectMap[p] && projectMap[p] === top.id);
    const byName = (projects || []).find((p) => normName(p) === normName(top.name));
    out.project = mapped || byName || top.name;
  }
  if (top.name === ARCHIVE_FOLDER) out.category = "تقارير";
  if (!second) return out;
  if (second.name === TASKS_FOLDER) {
    out.category = "مرفق مهمة";
    out.task_title = third?.name || "";
  } else if (DRIVE_CATEGORIES.includes(second.name)) {
    out.category = second.name;
  }
  return out;
}

// المسار النصي كما يظهر في Drive: «seem / Homera / تصاميم / logo.png»
export const drivePathText = (rootName, trail = [], fileName = "") =>
  [rootName, ...(trail || []).map((t) => t.name), fileName].filter(Boolean).join(" / ");

/**
 * صف الفهرس لملف Drive (بيانات Drive API الموثوقة فقط — لا شيء من المتصفح)
 * @param {object} f  نتيجة files.get / files.list
 * @param {{trail, rootName, projectMap, projects, uploader?:{name,email,role}}} ctx
 */
export function driveEntry(f, { trail = [], rootName = "", projectMap, projects, uploader } = {}) {
  const inf = inferFromDriveTrail(trail, { projectMap, projects });
  const by = uploader?.name
    ? uploader
    : { name: f.lastModifyingUser?.displayName || f.owners?.[0]?.displayName || "",
        email: f.lastModifyingUser?.emailAddress || f.owners?.[0]?.emailAddress || "", role: "" };
  return {
    source: "drive",
    source_ref: f.id,
    name: f.name || "",
    mime: f.mimeType || "",
    size: f.size ? Number(f.size) : 0,
    storage: "drive",
    drive_file_id: f.id,
    drive_path: drivePathText(rootName, trail, f.name),
    url: f.webViewLink || "",
    project: inf.project,
    category: inf.category,
    task_title: inf.task_title,
    checksum: f.md5Checksum || "",
    ...(f.createdTime || f.modifiedTime ? { uploaded_at: f.createdTime || f.modifiedTime } : {}),
    uploaded_by_name: by.name || "",
    uploaded_by_email: by.email || "",
    uploaded_by_role: by.role || "",
    status: f.trashed ? "deleted" : "active",
  };
}
