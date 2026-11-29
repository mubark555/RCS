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
// تصنيفات الفهرس (للرفع والتعديل الجماعي): تصنيفات Drive + «مستندات» للملفات النصية بلا مجلد تصنيف
export const INDEX_CATEGORIES = ["عقود", "تصاميم", "عروض", "تقارير", "فواتير", "محاضر", "تسجيلات", "مستندات", "أخرى"];

// كلمات مجلدات Drive الدالة على التصنيف (عربي/إنجليزي، تطابق كلمة كاملة بعد إزالة «ال»)
const CATEGORY_WORDS = {
  "عقود": ["عقد", "عقود", "اتفاقية", "اتفاقيات", "contract", "contracts", "agreement", "agreements", "nda"],
  "فواتير": ["فاتورة", "فواتير", "ايصال", "إيصال", "ايصالات", "إيصالات", "invoice", "invoices", "receipt", "receipts", "billing"],
  "محاضر": ["محضر", "محاضر", "اجتماع", "اجتماعات", "minutes", "meeting", "meetings", "mom"],
  "تقارير": ["تقرير", "تقارير", "احصائيات", "إحصائيات", "تحليلات", "report", "reports", "analytics", "insights"],
  "عروض": ["عرض", "عروض", "بروفايل", "بروفايلات", "presentation", "presentations", "deck", "decks", "proposal", "proposals", "profile", "pitch"],
  "تسجيلات": ["تسجيل", "تسجيلات", "فيديو", "فيديوهات", "فديو", "مقاطع", "مقطع", "ريلز", "ريل", "مونتاج", "تصوير", "موشن", "صوت", "صوتيات", "بودكاست",
    "video", "videos", "recording", "recordings", "reel", "reels", "footage", "motion", "montage", "audio", "voice", "podcast", "raw"],
  "تصاميم": ["تصميم", "تصاميم", "شعار", "شعارات", "هوية", "صور", "صورة", "جرافيك", "جرافيكس", "بوستر", "بوسترات", "بنر", "بنرات", "منشورات", "سوشال", "سوشيال",
    "design", "designs", "logo", "logos", "brand", "branding", "identity", "images", "image", "photos", "photo", "graphics", "graphic", "posts", "social", "mockup", "mockups", "assets", "artwork"],
  "مستندات": ["مستند", "مستندات", "وثائق", "وثيقة", "ملفات", "documents", "document", "docs", "files"],
};
const WORD_TO_CATEGORY = new Map(Object.entries(CATEGORY_WORDS).flatMap(([c, ws]) => ws.map((w) => [w.toLowerCase(), c])));
const words = (name) => String(name || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  .map((w) => (w.length > 3 && w.startsWith("ال") ? w.slice(2) : w));

/** التصنيف من اسم مجلد واحد («تصاميم السوشال»، «Videos 2026»، «العقود») أو "" */
export function categoryFromFolderName(name) {
  const n = String(name || "").trim();
  if (INDEX_CATEGORIES.includes(n) && n !== "أخرى") return n;
  for (const w of words(n)) {
    const c = WORD_TO_CATEGORY.get(w) || WORD_TO_CATEGORY.get(`ال${w}`);
    if (c) return c;
  }
  return "";
}

const EXT_CATEGORY = {
  "تصاميم": ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "heif", "bmp", "tif", "tiff", "psd", "ai", "eps", "fig", "sketch", "xd", "indd", "cdr", "raw", "cr2", "nef", "dng"],
  "تسجيلات": ["mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv", "flv", "3gp", "mts", "prproj", "aep", "mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"],
  "عروض": ["ppt", "pptx", "key", "odp", "pps", "ppsx"],
  "تقارير": ["xls", "xlsx", "csv", "ods", "numbers"],
  "مستندات": ["pdf", "doc", "docx", "txt", "rtf", "odt", "pages", "md"],
};
const EXT_TO_CATEGORY = new Map(Object.entries(EXT_CATEGORY).flatMap(([c, es]) => es.map((e) => [e, c])));
const MIME_CATEGORY = [
  [/^image\//, "تصاميم"], [/^(video|audio)\//, "تسجيلات"],
  [/presentation|powerpoint|google-apps\.presentation/, "عروض"],
  [/spreadsheet|excel|google-apps\.spreadsheet|text\/csv/, "تقارير"],
  [/pdf|msword|wordprocessing|google-apps\.document|^text\//, "مستندات"],
];

/** التصنيف من نوع الملف (الامتداد ثم mime) أو "" */
export function categoryFromFileType(name, mime) {
  const ext = String(name || "").includes(".") ? String(name).split(".").pop().toLowerCase() : "";
  if (EXT_TO_CATEGORY.has(ext)) return EXT_TO_CATEGORY.get(ext);
  const m = String(mime || "").toLowerCase();
  for (const [re, c] of MIME_CATEGORY) if (re.test(m)) return c;
  return "";
}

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
  } else {
    // أقرب مجلد للملف يحدد التصنيف (مثلاً: Homera / التسويق / فيديوهات ← تسجيلات)
    for (const seg of segs.slice(1).reverse()) {
      const c = categoryFromFolderName(seg.name);
      if (c) { out.category = c; break; }
    }
  }
  return out;
}

// المسار النصي كما يظهر في Drive: «seem / Homera / تصاميم / logo.png»
export const drivePathText = (rootName, trail = [], fileName = "") =>
  [rootName, ...(trail || []).map((t) => t.name), fileName].filter(Boolean).join(" / ");

/**
 * تاريخ التصوير/الإنشاء الأصلي: وقت التصوير من بيانات الصورة (EXIF «2026:11:29 10:12:00» بتوقيت الرياض)،
 * وإلا «آخر تعديل» إن كان أقدم من وقت الرفع (Drive يحفظ تاريخ الملف من جهاز الرافع — غالباً وقت التصوير للكاميرات).
 */
export function capturedAt(f) {
  const exif = String(f?.imageMediaMetadata?.time || "").match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (exif) {
    const t = Date.parse(`${exif[1]}-${exif[2]}-${exif[3]}T${exif[4]}:${exif[5]}:${exif[6]}+03:00`);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  const m = Date.parse(f?.modifiedTime || ""), c = Date.parse(f?.createdTime || "");
  if (!Number.isNaN(m) && !Number.isNaN(c) && m < c - 60000) return new Date(m).toISOString();
  return "";
}

/**
 * صف الفهرس لملف Drive (بيانات Drive API الموثوقة فقط — لا شيء من المتصفح)
 * @param {object} f  نتيجة files.get / files.list
 * @param {{trail, rootName, projectMap, projects, uploader?:{name,email,role}}} ctx
 */
export function driveEntry(f, { trail = [], rootName = "", projectMap, projects, uploader } = {}) {
  const inf = inferFromDriveTrail(trail, { projectMap, projects });
  // بلا مجلد تصنيف: من نوع الملف (صورة/فيديو/عرض/جدول/مستند)
  if (!inf.category) inf.category = categoryFromFileType(f.name, f.mimeType);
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
    ...(inf.category ? { category: inf.category } : {}), // بلا استنتاج: لا نمس تصنيفاً موجوداً
    task_title: inf.task_title,
    checksum: f.md5Checksum || "",
    ...(f.createdTime || f.modifiedTime ? { uploaded_at: f.createdTime || f.modifiedTime } : {}),
    ...(capturedAt(f) ? { captured_at: capturedAt(f) } : {}),
    uploaded_by_name: by.name || "",
    uploaded_by_email: by.email || "",
    uploaded_by_role: by.role || "",
    status: f.trashed ? "deleted" : "active",
  };
}
