// صفحة «فهرس الأرشيف»: الصلاحيات والفلاتر والعدادات (دوال نقية — تُختبر بـ node --test،
// وتُستخدم نفسها في الواجهة وفي تصدير Excel حتى يطابق التصدير ما يراه المستخدم بالضبط).

import { UNKNOWN_UPLOADER } from "./archiveIndex.mjs";
import { autoTitleParts, fileLabel, driveIdFromUrl, isLinkRow } from "./autoTitle.mjs";

const FIN_CATS = new Set(["مالية", "فواتير"]);
export const isFinanceRow = (r) => r?.confidentiality === "finance" || r?.source === "finance" || FIN_CATS.has(String(r?.category || "").trim());

/**
 * ما يحق للمستخدم رؤيته (نفس قيود قاعدة البيانات — طبقة ثانية، وللوضع المحلي)
 * @param {object[]} rows
 * @param {{scopeProjects?: string[]|null, canFinance?: boolean}} who
 *   scopeProjects: null = كل المشاريع؛ مصفوفة = مشاريعه فقط (العميل/النطاق المحدود) — الملفات بلا مشروع لا تظهر له
 */
export function visibleIndexRows(rows, { scopeProjects = null, canFinance = false } = {}) {
  return (rows || []).filter((r) => {
    if (!canFinance && isFinanceRow(r)) return false;
    if (Array.isArray(scopeProjects) && !scopeProjects.includes(r.project || "")) return false;
    return true;
  });
}

// ملف ناقص البيانات: بلا مشروع، أو بلا تصنيف/تصنيفه «أخرى»، أو رافعه غير معروف
export function missingFields(r) {
  const out = [];
  if (!r.project) out.push("بلا مشروع");
  if (!r.category || r.category === "أخرى") out.push("بلا تصنيف");
  if (!r.uploaded_by_name || r.uploaded_by_name === UNKNOWN_UPLOADER) out.push("الرافع غير معروف");
  return out;
}
export const isIncomplete = (r) => missingFields(r).length > 0;

const dayStart = (d) => (d ? new Date(`${d}T00:00:00`).getTime() : null);
const dayEnd = (d) => (d ? new Date(`${d}T23:59:59.999`).getTime() : null);

export const EMPTY_FILTERS = { q: "", project: "", category: "", source: "", uploader: "", from: "", to: "", status: "active", incomplete: false, naming: "", companions: false }; // naming: "" | "auto" (اسم تلقائي) | "named" (مسمّى)

// ---------- الاسم الواضح والملفات المرافقة ----------
// ملفات الكاميرا المرافقة (بيانات/مصغّرات) تُربط بالفيديو/الصورة في نفس المجلد: C3907M01.XML ← C3907.MP4
const MEDIA_EXT = new Set(["mp4", "mov", "mxf", "avi", "mts", "m2ts", "mkv", "m4v", "insv", "360", "wav", "mp3", "m4a", "jpg", "jpeg", "png", "heic", "arw", "cr2", "cr3", "nef", "dng", "raf", "orf", "rw2"]);
const SIDECAR_EXT = new Set(["xml", "thm", "xmp", "lrv", "lrf", "aae", "srt", "bim", "cpi", "smi", "ppn", "sidecar", "json"]);
const extOf = (n) => (String(n || "").includes(".") ? String(n).split(".").pop().toLowerCase() : "");
const stemOf = (n) => String(n || "").replace(/\.[^.]*$/, "").toUpperCase();
const folderOf = (r) => (r.drive_path ? r.drive_path.split(" / ").slice(0, -1).join(" / ") : `${r.source}|${r.project || ""}|${r.task_id || ""}`);

/** يربط كل ملف مرافق بملفه الأساسي في نفس المجلد. يرجع Map<id المرافق, الصف الأساسي> */
export function companionMap(rows) {
  const media = new Map(); // folder → [{stem, row}]
  for (const r of rows || []) {
    if (!MEDIA_EXT.has(extOf(r.name))) continue;
    const k = folderOf(r);
    if (!media.has(k)) media.set(k, []);
    media.get(k).push({ stem: stemOf(r.name), row: r });
  }
  const out = new Map();
  for (const r of rows || []) {
    if (!SIDECAR_EXT.has(extOf(r.name))) continue;
    const st = stemOf(r.name);
    let best = null;
    for (const m of media.get(folderOf(r)) || []) {
      if (!m.stem || !st.startsWith(m.stem)) continue;
      const rest = st.slice(m.stem.length);
      // نفس الاسم، أو لاحقة كاميرا قصيرة (M01 / _01 / -THUMB …)
      if (rest && !/^[-_ ]?[A-Z]{1,5}\d{0,3}$/.test(rest)) continue;
      if (!best || m.stem.length > best.stem.length) best = m;
    }
    if (best) out.set(String(r.id), best.row);
  }
  return out;
}

/**
 * يضيف لكل صف:
 *   display_title — الاسم الواضح الذي كتبه موظف، وإلا الاسم التلقائي المقترح (والمرافق يأخذ اسم ملفه الأساسي)
 *   title_kind    — "named" (كتبه موظف) أو "auto" (تلقائي)
 *   companion_of  — الصف الأساسي إن كان ملفاً مرافقاً
 */
export function annotateRows(rows) {
  const comp = companionMap(rows);
  const driveById = new Map();
  for (const r of rows || []) if (r.source === "drive" && r.source_ref) driveById.set(String(r.source_ref), r);
  const nameOf = (r) => {
    const t = String(r.title || "").trim();
    if (t) return { display_title: t, title_full: t, title_kind: "named" };
    const { short, full } = autoTitleParts(r);
    return { display_title: short, title_full: full, title_kind: "auto" };
  };
  return (rows || []).map((r) => {
    const parent = comp.get(String(r.id)) || null;
    // رابط على ملف Drive موجود في الفهرس: نعرض اسم ذاك الملف في عمود «اسم الملف»
    const linked = isLinkRow(r) ? driveById.get(driveIdFromUrl(r.url || r.name)) || null : null;
    const fl = fileLabel(r, linked);
    return {
      ...r, ...nameOf(parent || r),
      file_label: fl.label, file_label_sub: fl.sub,
      linked_drive: linked ? { id: linked.id, name: linked.name, archive_code: linked.archive_code } : null,
      companion_of: parent ? { id: parent.id, name: parent.name, archive_code: parent.archive_code } : null,
    };
  });
}
/** «اسم تلقائي»: يحتاج تسمية من موظف (المرافق يتبع ملفه الأساسي فلا يُعدّ) */
export const isUntitled = (r) => !r.companion_of && (r.title_kind ? r.title_kind === "auto" : !String(r.title || "").trim());

/**
 * @param {object[]} rows
 * @param {typeof EMPTY_FILTERS} f   project: "__none__" = بلا مشروع
 */
export function filterIndexRows(rows, f = EMPTY_FILTERS) {
  const q = String(f.q || "").trim().toLowerCase();
  const from = dayStart(f.from), to = dayEnd(f.to);
  return (rows || []).filter((r) => {
    if (f.status && f.status !== "all" && (r.status || "active") !== f.status) return false;
    if (f.project === "__none__" ? r.project : f.project && r.project !== f.project) return false;
    if (f.category && (r.category || "") !== f.category) return false;
    if (f.source && r.source !== f.source) return false;
    if (f.uploader && (r.uploaded_by_name || "") !== f.uploader) return false;
    const t = Date.parse(r.uploaded_at || "");
    if (from != null && !(t >= from)) return false;
    if (to != null && !(t <= to)) return false;
    if (f.incomplete && !isIncomplete(r)) return false;
    if (!f.companions && r.companion_of) return false; // المرافقة مخفية افتراضياً (تأخذ اسم ملفها الأساسي)
    if (f.naming === "auto" && !isUntitled(r)) return false;
    if (f.naming === "named" && (r.companion_of || isUntitled(r))) return false;
    if (q && !`${r.title || ""} ${r.display_title || ""} ${r.title_full || ""} ${r.file_label || ""} ${r.name || ""} ${r.archive_code || ""} ${r.note || ""} ${r.drive_path || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

// العدادات أعلى الصفحة (على الصفوف المرئية للمستخدم، والملفات الفعّالة فقط)
export function indexStats(rows, now = new Date()) {
  const active = (rows || []).filter((r) => (r.status || "active") === "active");
  const ym = `${now.getFullYear()}-${now.getMonth()}`;
  const thisMonth = active.filter((r) => { const d = new Date(r.uploaded_at || ""); return `${d.getFullYear()}-${d.getMonth()}` === ym; });
  return {
    total: active.length,
    size: active.reduce((s, r) => s + (Number(r.size) || 0), 0),
    thisMonth: thisMonth.length,
    incomplete: active.filter(isIncomplete).length,
    untitled: active.filter(isUntitled).length,
    companions: active.filter((r) => r.companion_of).length,
    deleted: (rows || []).length - active.length,
  };
}

export function fmtBytes(bytes) {
  const n0 = Number(bytes) || 0;
  if (!n0) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = n0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

// قيم الفلاتر المتاحة من الصفوف المرئية
export function filterOptions(rows) {
  const uniq = (k) => [...new Set((rows || []).map((r) => r[k]).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), "ar"));
  return { projects: uniq("project"), categories: uniq("category"), uploaders: uniq("uploaded_by_name"), sources: uniq("source") };
}

// الرابط الدائم الداخلي (يُوضع في Excel بدل الروابط الموقّعة التي تنتهي صلاحيتها)
export const permalink = (origin, id) => `${String(origin || "").replace(/\/$/, "")}/archive?file=${encodeURIComponent(id)}`;
