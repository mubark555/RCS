// فهرس الأرشيف: قواعد رقم الأرشفة (نسخة JS مطابقة لدوال Postgres في
// supabase/migrations/2026-11-28-file-index.sql — للعرض والمعاينة ودليل الترميز فقط).
// الرقم الحقيقي يتولّد دائماً داخل قاعدة البيانات، وليس في المتصفح.
//
//   GCC-<رمز المشروع>-<رمز التصنيف>-<السنة>-<تسلسل 4 أرقام>   مثل GCC-HOM-DSN-2026-0042

export const ARCHIVE_PREFIX = "GCC";
export const NO_PROJECT_CODE = "GEN";
export const UNKNOWN_UPLOADER = "غير معروف — قبل تفعيل الفهرسة";

// رموز المشاريع الافتراضية (تُعدّل من «تخصيص النظام» ← app_settings.archive_codes.projects)
export const DEFAULT_PROJECT_CODES = {
  "ZL Tours": "ZLT",
  "SEEM Prime": "SEM",
  "Qanif": "QNF",
  "JAZ Chocolate": "JAZ",
  "Homera": "HOM",
  "eat plus": "EAT",
};

export const CATEGORY_CODES = {
  "عقود": "CON",
  "تصاميم": "DSN",
  "عروض": "PRS",
  "تقارير": "RPT",
  "فواتير": "INV",
  "محاضر": "MIN",
  "تسجيلات": "REC",
  "أخرى": "OTH",
  "مرفق مهمة": "TSK",
  "ملف مشروع": "PRJ",
  "مالية": "FIN",
  "محادثة": "CHT",
  "مستندات": "DOC",
};

// رمز التصنيف الاحتياطي حسب المصدر (إن لم يكن التصنيف من القائمة)
const SOURCE_FALLBACK_CODE = {
  task_attachment: "TSK",
  task_comment: "CHT",
  chat: "CHT",
  finance: "FIN",
  project_file: "PRJ",
};

export const SOURCES = {
  archive: "الأرشيف",
  task_attachment: "مرفق مهمة",
  finance: "المالية",
  project_file: "ملف مشروع",
  task_comment: "شات المهمة",
  chat: "المحادثات",
  drive: "Google Drive",
  link: "رابط",
  meeting: "الاجتماعات",
  task_link: "روابط المهام",
};

export const STORAGES = { supabase: "تخزين النظام", drive: "Google Drive", external: "رابط خارجي" };
export const CONFIDENTIALITY = { public: "عام", internal: "داخلي", finance: "مالي (سري)" };
export const STATUSES = { active: "فعّال", deleted: "محذوف" };

const FINANCE_CATEGORIES = new Set(["مالية", "فواتير"]);

// تطبيع اسم المشروع للمطابقة: «ZL.Tours» = «ZL Tours» = «zl-tours»
export const normName = (s) => String(s || "").replace(/[\s._/\\()-]+/g, "").toLowerCase();

const DEFAULTS_NORM = Object.fromEntries(Object.entries(DEFAULT_PROJECT_CODES).map(([k, v]) => [normName(k), v]));

export const isValidCode = (c) => /^[A-Z0-9]{2,5}$/.test(String(c || ""));

// رمز تلقائي لمشروع جديد: أول 3 أحرف لاتينية (يُكمل بـ X)، وإن لم توجد أحرف لاتينية = PRJ
export function autoProjectCode(name) {
  const letters = String(name || "").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase();
  return letters ? letters.padEnd(3, "X") : "PRJ";
}

/**
 * رمز المشروع: التخصيص ← الافتراضي ← تلقائي
 * @param {string} project
 * @param {Record<string,string>} [overrides]  app_settings.archive_codes.projects
 */
export function projectCode(project, overrides = {}) {
  const n = normName(project);
  if (!n || n === "عام" || n === "بدونمشروع") return NO_PROJECT_CODE;
  for (const [k, v] of Object.entries(overrides || {})) {
    const c = String(v || "").trim().toUpperCase();
    if (normName(k) === n && isValidCode(c)) return c;
  }
  return DEFAULTS_NORM[n] || autoProjectCode(project);
}

export function categoryCode(category, source) {
  return CATEGORY_CODES[String(category || "").trim()] || SOURCE_FALLBACK_CODE[source] || "OTH";
}

export function formatArchiveCode({ project, category, source, year, seq, overrides }) {
  const n = Number(seq) || 0;
  const s = n > 9999 ? String(n) : String(n).padStart(4, "0");
  return `${ARCHIVE_PREFIX}-${projectCode(project, overrides)}-${categoryCode(category, source)}-${year}-${s}`;
}

export const ARCHIVE_CODE_RE = /^GCC-[A-Z0-9]{2,5}-[A-Z]{3}-\d{4}-\d{4,}$/;

export function parseArchiveCode(code) {
  const m = String(code || "").match(/^GCC-([A-Z0-9]{2,5})-([A-Z]{3})-(\d{4})-(\d{4,})$/);
  return m ? { project: m[1], category: m[2], year: Number(m[3]), seq: Number(m[4]) } : null;
}

// السرية: الفواتير/المالية = finance دائماً
export function confidentialityFor({ source, category, confidentiality }) {
  if (source === "finance" || FINANCE_CATEGORIES.has(String(category || "").trim())) return "finance";
  return confidentiality && CONFIDENTIALITY[confidentiality] ? confidentiality : "internal";
}

// رموز المشاريع الفعلية للعرض في «تخصيص النظام» ودليل الترميز
export function projectCodeTable(projectNames = [], overrides = {}) {
  const seen = new Map();
  // أسماء مشاريع النظام أولاً (كما تُكتب فيه)، ثم الافتراضية غير الموجودة
  for (const name of [...projectNames, ...Object.keys(DEFAULT_PROJECT_CODES)]) {
    const n = normName(name);
    if (n && !seen.has(n)) seen.set(n, { name, code: projectCode(name, overrides) });
  }
  return [...seen.values(), { name: "بدون مشروع", code: NO_PROJECT_CODE }];
}
