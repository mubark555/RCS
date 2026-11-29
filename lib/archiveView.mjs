// صفحة «فهرس الأرشيف»: الصلاحيات والفلاتر والعدادات (دوال نقية — تُختبر بـ node --test،
// وتُستخدم نفسها في الواجهة وفي تصدير Excel حتى يطابق التصدير ما يراه المستخدم بالضبط).

import { UNKNOWN_UPLOADER } from "./archiveIndex.mjs";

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

export const EMPTY_FILTERS = { q: "", project: "", category: "", source: "", uploader: "", from: "", to: "", status: "active", incomplete: false };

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
    if (q && !`${r.name || ""} ${r.archive_code || ""} ${r.note || ""}`.toLowerCase().includes(q)) return false;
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
