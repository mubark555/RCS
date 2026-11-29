// تصدير «فهرس الأرشيف» إلى Excel احترافي (exceljs).
//  • buildExportModel: نموذج بيانات نقي من الصفوف المرئية للمستخدم (نفس الفلاتر والصلاحيات) — يُختبر بـ node --test
//  • writeWorkbook:     يبني المصنّف من النموذج (ExcelJS يُمرَّر: dynamic import في المتصفح، أو import في الخادم للنسخة الشهرية)
// كل الشيتات من اليمين لليسار، بخط Cairo، وبألوان الهوية من متغيرات app/globals.css.

import {
  SOURCES, CONFIDENTIALITY, STATUSES, CATEGORY_CODES, UNKNOWN_UPLOADER, ARCHIVE_PREFIX, NO_PROJECT_CODE,
  projectCodeTable,
} from "./archiveIndex.mjs";
import { missingFields, fmtBytes, permalink, EMPTY_FILTERS } from "./archiveView.mjs";

// ألوان الهوية — مطابقة لمتغيرات :root في app/globals.css (الواجهة تمرّر القيم الفعلية من CSS إن خُصّص اللون)
export const THEME = {
  primary: "#e05a50",     // --primary
  primary2: "#cf4940",    // --primary-2
  primarySoft: "#fcece9", // --primary-soft
  ink: "#2c2b34",         // --ink
  text2: "#5f5c65",       // --text-2
  muted: "#9c968d",       // --muted
  surface2: "#faf6f0",    // --surface-2
  border: "#ece5da",      // --border
  teal: "#3f8e7f",        // --teal
  tealSoft: "#e4f0ec",    // --teal-soft
  bg: "#f4efe8",          // --bg
};
export const FONT = "Cairo";
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000; // السعودية UTC+3 بلا توقيت صيفي

export const exportFileName = (now = new Date()) => `فهرس-أرشيف-GCC-${riyadhDate(now)}.xlsx`;
export const monthlyFileName = (year, month) => `فهرس-أرشيف-GCC-${year}-${String(month).padStart(2, "0")}.xlsx`;

// YYYY-MM-DD بتوقيت الرياض
export function riyadhDate(d = new Date()) {
  return new Date(d.getTime() + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}

// تاريخ Excel حقيقي يُعرض بتوقيت الرياض (Excel لا يعرف المناطق الزمنية: نخزّن الوقت المحلي كما هو)
export function toExcelDate(iso) {
  const t = Date.parse(iso || "");
  return Number.isNaN(t) ? null : new Date(t + RIYADH_OFFSET_MS);
}

const fmtLocal = (d) => {
  const x = new Date(d.getTime() + RIYADH_OFFSET_MS).toISOString();
  return `${x.slice(8, 10)}/${x.slice(5, 7)}/${x.slice(0, 4)} ${x.slice(11, 16)}`;
};

// وصف الفلاتر المطبّقة بالعربي
export function describeFilters(f = EMPTY_FILTERS) {
  const out = [];
  if (f.q) out.push(["بحث", f.q]);
  if (f.project) out.push(["المشروع", f.project === "__none__" ? "بدون مشروع" : f.project]);
  if (f.category) out.push(["التصنيف", f.category]);
  if (f.source) out.push(["المصدر", SOURCES[f.source] || f.source]);
  if (f.uploader) out.push(["الرافع", f.uploader]);
  if (f.from) out.push(["من تاريخ", f.from]);
  if (f.to) out.push(["إلى تاريخ", f.to]);
  out.push(["الحالة", f.status === "all" ? "الكل" : STATUSES[f.status || "active"] || f.status]);
  if (f.incomplete) out.push(["ناقصة البيانات فقط", "نعم"]);
  return out;
}
export const filtersText = (f) => describeFilters(f).map(([k, v]) => `${k}: ${v}`).join("، ");

const byCount = (map) => [...map.entries()].sort((a, b) => b[1].count - a[1].count || String(a[0]).localeCompare(String(b[0]), "ar"));

/**
 * @param {object[]} rows  الصفوف بعد صلاحيات المستخدم والفلاتر (نفس ما يراه في الصفحة)
 * @param {{filters, exportedBy, now, origin, projectNames, codeOverrides, lastSync, title}} ctx
 *   lastSync: app_settings.archive_sync.last (لـ«ملفات Drive غير المسجلة» في ملاحظات الجودة)
 */
export function buildExportModel(rows, ctx = {}) {
  const now = ctx.now || new Date();
  // الأحدث أولاً، وعند تساوي الوقت: رقم الأرشفة الأحدث
  const list = [...(rows || [])].sort((a, b) =>
    String(b.uploaded_at || "").localeCompare(String(a.uploaded_at || "")) || codeOrder(b.archive_code) - codeOrder(a.archive_code));
  const active = list.filter((r) => (r.status || "active") === "active");
  const deleted = list.filter((r) => r.status === "deleted");
  const size = (xs) => xs.reduce((s, r) => s + (Number(r.size) || 0), 0);

  // ---- الفهرس الرئيسي ----
  const main = list.map((r, i) => ({
    n: i + 1,
    archive_code: r.archive_code || "",
    title: String(r.display_title ?? r.title ?? "").trim(),
    title_kind: r.companion_of ? "مرافق" : r.title_kind === "auto" || (!r.title_kind && !String(r.title || "").trim()) ? "تلقائي" : "مسمّى",
    name: r.file_label || r.name || "", // رابط بلا عنوان: نوعه مختصراً بدل الرابط الطويل
    ext: (r.ext || "").toUpperCase(),
    size_text: fmtBytes(r.size),
    size_bytes: Number(r.size) || 0,
    project: r.project || "",
    category: r.category || "",
    source: SOURCES[r.source] || r.source || "",
    task: r.task_title || "",
    uploader: r.uploaded_by_name || "",
    role: ROLE_AR[r.uploaded_by_role] || r.uploaded_by_role || "",
    uploaded_at: toExcelDate(r.uploaded_at),
    drive_path: r.drive_path || "",
    link: ctx.origin ? permalink(ctx.origin, r.id) : "",
    confidentiality: CONFIDENTIALITY[r.confidentiality] || r.confidentiality || "",
    status: STATUSES[r.status || "active"] || r.status || "",
    note: r.note || "",
    deleted: r.status === "deleted",
  }));

  // ---- الملخص: حسب المشروع وحسب التصنيف ----
  const agg = (key) => {
    const m = new Map();
    for (const r of list) {
      const k = r[key] || (key === "project" ? "بدون مشروع" : "بلا تصنيف");
      const e = m.get(k) || { count: 0, size: 0, active: 0, deleted: 0 };
      e.count++; e.size += Number(r.size) || 0;
      if (r.status === "deleted") e.deleted++; else e.active++;
      m.set(k, e);
    }
    return byCount(m).map(([k, v]) => ({ key: k, ...v, size_text: fmtBytes(v.size) }));
  };
  const byProject = agg("project");
  const byCategory = agg("category");

  // ---- حسب المشروع (مصفوفة: المشروع × التصنيف) ----
  const categories = [...new Set(list.map((r) => r.category || "بلا تصنيف"))].sort((a, b) => a.localeCompare(b, "ar"));
  const matrix = byProject.map((p) => {
    const rs = list.filter((r) => (r.project || "بدون مشروع") === p.key);
    const counts = Object.fromEntries(categories.map((c) => [c, rs.filter((r) => (r.category || "بلا تصنيف") === c).length]));
    const last = rs.reduce((m, r) => (String(r.uploaded_at || "") > m ? String(r.uploaded_at) : m), "");
    return { project: p.key, counts, total: rs.length, size_bytes: p.size, size_text: p.size_text, last_upload: toExcelDate(last) };
  });

  // ---- سجل الحذف ----
  const deletions = deleted
    .sort((a, b) => String(b.deleted_at || "").localeCompare(String(a.deleted_at || "")))
    .map((r) => ({
      archive_code: r.archive_code, name: r.name, project: r.project || "", category: r.category || "",
      source: SOURCES[r.source] || r.source, uploader: r.uploaded_by_name || "",
      deleted_by: r.deleted_by || "", deleted_at: toExcelDate(r.deleted_at), link: ctx.origin ? permalink(ctx.origin, r.id) : "",
    }));

  // ---- ملاحظات الجودة (على الملفات الفعّالة) ----
  const brief = (r, extra = "") => ({ archive_code: r.archive_code, name: r.name, project: r.project || "", category: r.category || "",
    uploader: r.uploaded_by_name || "", uploaded_at: toExcelDate(r.uploaded_at), detail: extra, link: ctx.origin ? permalink(ctx.origin, r.id) : "" });
  const dupGroups = [];
  const seenDup = new Set();
  const group = (keyOf, label) => {
    const m = new Map();
    for (const r of active) { const k = keyOf(r); if (k) m.set(k, [...(m.get(k) || []), r]); }
    for (const [, rs] of m) {
      if (rs.length < 2) continue;
      const sig = rs.map((r) => r.id).sort().join("|");
      if (seenDup.has(sig)) continue;
      seenDup.add(sig);
      dupGroups.push({ label, rows: rs });
    }
  };
  group((r) => (r.checksum ? `md5:${r.checksum}` : ""), "نفس البصمة (checksum)");
  group((r) => (r.name && Number(r.size) ? `ns:${r.name.trim().toLowerCase()}|${r.size}` : ""), "نفس الاسم والحجم");

  const visibleCodes = new Set(list.map((r) => r.archive_code));
  const driveNew = (ctx.lastSync?.drive_new || []).filter((x) => visibleCodes.has(x.archive_code));

  const quality = [
    { title: "ملفات بلا مشروع", rows: active.filter((r) => !r.project).map((r) => brief(r)) },
    { title: "ملفات بلا تصنيف أو تصنيفها «أخرى»", rows: active.filter((r) => !r.category || r.category === "أخرى").map((r) => brief(r, r.category || "بلا تصنيف")) },
    { title: "تكرارات محتملة", rows: dupGroups.flatMap((g, i) => g.rows.map((r) => brief(r, `مجموعة ${i + 1} — ${g.label}`))) },
    {
      title: "ملفات Drive لم تكن مسجّلة في الفهرس (من آخر مزامنة)",
      note: ctx.lastSync ? `آخر مزامنة: ${ctx.lastSync.finished_at ? fmtLocal(new Date(ctx.lastSync.finished_at)) : "—"}` : "لم تُشغَّل المزامنة بعد",
      rows: driveNew.map((x) => {
        const r = list.find((y) => y.archive_code === x.archive_code) || x;
        return brief(r, r.drive_path || x.drive_path || "");
      }),
    },
    { title: "ملفات رافعها غير معروف", rows: active.filter((r) => !r.uploaded_by_name || r.uploaded_by_name === UNKNOWN_UPLOADER).map((r) => brief(r)) },
  ];

  // ---- دليل الترميز ----
  const guide = {
    format: `${ARCHIVE_PREFIX}-<رمز المشروع>-<رمز التصنيف>-<السنة>-<تسلسل 4 أرقام>`,
    example: `${ARCHIVE_PREFIX}-HOM-DSN-2026-0042`,
    notes: [
      "التسلسل سنوي وعام على كل المشاريع، ويتولّد داخل قاعدة البيانات لحظة تسجيل الملف.",
      "الرقم لا يتغير أبداً بعد توليده، حتى لو تغيّر تصنيف الملف أو مشروعه.",
      "السنة بتاريخ رفع الملف بتوقيت الرياض.",
      `${NO_PROJECT_CODE} = ملف بدون مشروع. المشروع الجديد ياخذ تلقائياً أول 3 أحرف لاتينية من اسمه (يُعدّل من «تخصيص النظام»).`,
      "الفواتير والمالية سرّيتها «مالي» دائماً، ولا تظهر إلا لمن يملك صلاحية المالية.",
    ],
    projects: projectCodeTable(ctx.projectNames || [], ctx.codeOverrides || {}),
    categories: Object.entries(CATEGORY_CODES).map(([name, code]) => ({ name, code })),
    sources: Object.entries(SOURCES).map(([key, name]) => ({ key, name })),
  };

  return {
    title: ctx.title || "فهرس أرشيف GCC — سيم برايم × ڤيوليت",
    exportedAt: toExcelDate(now.toISOString()),
    exportedAtText: fmtLocal(now),
    exportedBy: ctx.exportedBy || "",
    filters: describeFilters(ctx.filters || EMPTY_FILTERS),
    totals: { count: list.length, size: size(list), size_text: fmtBytes(size(list)), active: active.length, deleted: deleted.length, incomplete: active.filter((r) => missingFields(r).length).length },
    byProject, byCategory, categories, matrix, main, deletions, quality, guide,
  };
}

// ترتيب رقم الأرشفة: السنة ثم التسلسل
const codeOrder = (code) => { const m = String(code || "").match(/-(\d{4})-(\d+)$/); return m ? Number(m[1]) * 1e7 + Number(m[2]) : 0; };

const ROLE_AR = { manager: "مدير", member: "عضو", client: "عميل" };

// ======================= كتابة المصنّف =======================
const argb = (hex) => `FF${String(hex || "#000000").replace("#", "").slice(0, 6).toUpperCase()}`;
const fill = (hex) => ({ type: "pattern", pattern: "solid", fgColor: { argb: argb(hex) } });
const DATE_FMT = "dd/mm/yyyy hh:mm";

/**
 * @param {typeof import("exceljs")} ExcelJS
 * @param {ReturnType<typeof buildExportModel>} m
 * @param {Partial<typeof THEME>} [theme]
 */
export function writeWorkbook(ExcelJS, m, theme = {}) {
  const T = { ...THEME, ...Object.fromEntries(Object.entries(theme || {}).filter(([, v]) => /^#[0-9a-f]{6}$/i.test(String(v || "")))) };
  const wb = new ExcelJS.Workbook();
  wb.creator = "GCC — مركز القيادة الموحد";
  wb.created = new Date();
  wb.title = m.title;

  const base = { name: FONT, size: 10, color: { argb: argb(T.ink) } };
  const border = { style: "thin", color: { argb: argb(T.border) } };
  const borders = { top: border, bottom: border, left: border, right: border };
  const newSheet = (name, frozenRow = 0) => {
    const ws = wb.addWorksheet(name, {
      views: [{ rightToLeft: true, showGridLines: false, ...(frozenRow ? { state: "frozen", ySplit: frozenRow } : {}) }],
      properties: { defaultRowHeight: 18 },
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    });
    return ws;
  };
  const styleAll = (ws) => ws.eachRow({ includeEmpty: false }, (row) => row.eachCell({ includeEmpty: false }, (c) => {
    c.font = { ...base, ...(c.font || {}) };
    c.alignment = { readingOrder: "rtl", vertical: "middle", horizontal: "right", wrapText: false, ...(c.alignment || {}) };
  }));
  const header = (row) => {
    row.height = 24;
    row.eachCell((c) => {
      c.font = { ...base, bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = fill(T.primary);
      c.border = borders;
      c.alignment = { readingOrder: "rtl", vertical: "middle", horizontal: "center", wrapText: true };
    });
  };
  const titleRow = (ws, text, span, sub) => {
    ws.mergeCells(1, 1, 1, span);
    const c = ws.getCell(1, 1);
    c.value = text;
    c.font = { ...base, size: 16, bold: true, color: { argb: argb(T.primary2) } };
    c.alignment = { readingOrder: "rtl", vertical: "middle", horizontal: "right" };
    ws.getRow(1).height = 30;
    if (sub) {
      ws.mergeCells(2, 1, 2, span);
      const s = ws.getCell(2, 1);
      s.value = sub;
      s.font = { ...base, color: { argb: argb(T.muted) } };
    }
  };
  const zebra = (row, i, muted = false) => row.eachCell({ includeEmpty: true }, (c) => {
    c.border = borders;
    if (i % 2 === 1) c.fill = fill(T.surface2);
    if (muted) c.font = { ...base, color: { argb: argb(T.muted) }, italic: true };
  });
  const link = (c, url, text = "فتح") => {
    if (!url) return;
    c.value = { text, hyperlink: url, tooltip: url };
    c.font = { ...base, color: { argb: argb(T.primary2) }, underline: true };
  };
  const section = (ws, r, text, span) => {
    ws.mergeCells(r, 1, r, span);
    const c = ws.getCell(r, 1);
    c.value = text;
    c.font = { ...base, size: 12, bold: true, color: { argb: argb(T.ink) } };
    c.fill = fill(T.primarySoft);
    c.alignment = { readingOrder: "rtl", vertical: "middle", horizontal: "right" };
    ws.getRow(r).height = 22;
  };
  const kv = (ws, r, k, v, numFmt) => {
    const a = ws.getCell(r, 1), b = ws.getCell(r, 2);
    a.value = k; a.font = { ...base, bold: true, color: { argb: argb(T.text2) } }; a.fill = fill(T.surface2); a.border = borders;
    b.value = v; b.border = borders; if (numFmt) b.numFmt = numFmt;
    b.alignment = { readingOrder: "rtl", horizontal: "right", vertical: "middle" };
  };

  // ---------- 1) الملخص ----------
  {
    const ws = newSheet("الملخص");
    ws.columns = [{ width: 30 }, { width: 26 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 16 }];
    titleRow(ws, m.title, 6, "تقرير فهرس الأرشيف — سجل موحّد لكل ملفات النظام برقم أرشفة ثابت");
    let r = 4;
    section(ws, r++, "بيانات التصدير", 6);
    kv(ws, r++, "تاريخ ووقت التصدير", m.exportedAt, DATE_FMT);
    kv(ws, r++, "صدّره", m.exportedBy || "—");
    r++;
    section(ws, r++, "الفلاتر المطبّقة", 6);
    for (const [k, v] of m.filters) kv(ws, r++, k, v);
    r++;
    section(ws, r++, "الإجماليات", 6);
    kv(ws, r++, "عدد الملفات", m.totals.count, "#,##0");
    kv(ws, r++, "الحجم الكلي", m.totals.size_text);
    kv(ws, r++, "فعّال", m.totals.active, "#,##0");
    kv(ws, r++, "محذوف", m.totals.deleted, "#,##0");
    kv(ws, r++, "ناقصة البيانات (من الفعّالة)", m.totals.incomplete, "#,##0");
    const table = (title, keyLabel, data) => {
      r++;
      section(ws, r++, title, 6);
      const h = ws.getRow(r++);
      h.values = [keyLabel, "عدد الملفات", "فعّال", "محذوف", "الحجم", "الحجم (بايت)"];
      header(h);
      data.forEach((d, i) => {
        const row = ws.getRow(r++);
        row.values = [d.key, d.count, d.active, d.deleted, d.size_text, d.size];
        [2, 3, 4, 6].forEach((c) => { row.getCell(c).numFmt = "#,##0"; });
        zebra(row, i);
      });
    };
    table("حسب المشروع", "المشروع", m.byProject);
    table("حسب التصنيف", "التصنيف", m.byCategory);
    styleAll(ws);
  }

  // ---------- 2) الفهرس الرئيسي ----------
  {
    const ws = newSheet("الفهرس الرئيسي", 1);
    const cols = [
      ["م", "n", 6], ["رقم الأرشفة", "archive_code", 24], ["الاسم الواضح", "title", 40], ["نوع الاسم", "title_kind", 10], ["اسم الملف", "name", 32], ["الامتداد", "ext", 9],
      ["الحجم", "size_text", 11], ["الحجم (بايت)", "size_bytes", 14], ["المشروع", "project", 18], ["التصنيف", "category", 14],
      ["المصدر", "source", 14], ["المهمة المرتبطة", "task", 28], ["رفعه", "uploader", 22], ["الدور", "role", 9],
      ["تاريخ الرفع", "uploaded_at", 18], ["مسار Drive", "drive_path", 44], ["رابط الفتح", "link", 12],
      ["السرية", "confidentiality", 12], ["الحالة", "status", 10], ["ملاحظات", "note", 34],
    ];
    ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));
    ws.getColumn("size_bytes").hidden = true;
    ws.getColumn("uploaded_at").numFmt = DATE_FMT;
    ws.getColumn("size_bytes").numFmt = "#,##0";
    header(ws.getRow(1));
    m.main.forEach((d, i) => {
      const row = ws.addRow({ ...d, link: "" });
      zebra(row, i, d.deleted);
      row.getCell("uploaded_at").numFmt = DATE_FMT;
      if (d.link) link(row.getCell("link"), d.link);
      if (d.deleted) row.getCell("link").font = { ...base, color: { argb: argb(T.muted) }, underline: true };
      row.getCell("archive_code").font = { ...base, bold: true, ...(d.deleted ? { color: { argb: argb(T.muted) } } : {}) };
    });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, m.main.length + 1), column: cols.length } };
    styleAll(ws);
    ws.getRow(1).eachCell((c) => { c.alignment = { readingOrder: "rtl", vertical: "middle", horizontal: "center", wrapText: true }; });
  }

  // ---------- 3) حسب المشروع ----------
  {
    const ws = newSheet("حسب المشروع", 1);
    const head = ["المشروع", ...m.categories, "الإجمالي", "الحجم الكلي", "الحجم (بايت)", "آخر رفع"];
    ws.columns = head.map((h, i) => ({ header: h, width: i === 0 ? 22 : i > m.categories.length ? 16 : Math.max(10, h.length + 4) }));
    header(ws.getRow(1));
    m.matrix.forEach((d, i) => {
      const row = ws.addRow([d.project, ...m.categories.map((c) => d.counts[c] || 0), d.total, d.size_text, d.size_bytes, d.last_upload]);
      zebra(row, i);
      for (let c = 2; c <= m.categories.length + 2; c++) row.getCell(c).numFmt = "#,##0";
      row.getCell(m.categories.length + 4).numFmt = "#,##0";
      row.getCell(head.length).numFmt = DATE_FMT;
      row.getCell(1).font = { ...base, bold: true };
    });
    if (m.matrix.length) {
      const tot = ws.addRow(["الإجمالي", ...m.categories.map((c) => m.matrix.reduce((s, d) => s + (d.counts[c] || 0), 0)), m.totals.count, m.totals.size_text, m.totals.size, null]);
      tot.eachCell({ includeEmpty: true }, (c) => { c.font = { ...base, bold: true }; c.fill = fill(T.tealSoft); c.border = borders; });
    }
    ws.getColumn(m.categories.length + 4).hidden = true;
    styleAll(ws);
  }

  // ---------- 4) سجل الحذف ----------
  {
    const ws = newSheet("سجل الحذف", 1);
    ws.columns = [
      { header: "رقم الأرشفة", key: "archive_code", width: 24 }, { header: "اسم الملف", key: "name", width: 36 },
      { header: "المشروع", key: "project", width: 18 }, { header: "التصنيف", key: "category", width: 14 },
      { header: "المصدر", key: "source", width: 14 }, { header: "رفعه", key: "uploader", width: 22 },
      { header: "حذفه", key: "deleted_by", width: 22 }, { header: "تاريخ الحذف", key: "deleted_at", width: 18 },
      { header: "الرابط", key: "link", width: 10 },
    ];
    header(ws.getRow(1));
    if (!m.deletions.length) ws.addRow(["لا توجد ملفات محذوفة ضمن الفلاتر الحالية."]);
    m.deletions.forEach((d, i) => {
      const row = ws.addRow({ ...d, link: "" });
      zebra(row, i);
      row.getCell("deleted_at").numFmt = DATE_FMT;
      if (d.link) link(row.getCell("link"), d.link);
    });
    styleAll(ws);
  }

  // ---------- 5) ملاحظات الجودة ----------
  {
    const ws = newSheet("ملاحظات الجودة");
    ws.columns = [{ width: 24 }, { width: 36 }, { width: 18 }, { width: 14 }, { width: 22 }, { width: 18 }, { width: 40 }, { width: 10 }];
    titleRow(ws, "ملاحظات الجودة", 8, "ملفات تحتاج مراجعة لاكتمال بياناتها أو احتمال تكرارها (على الملفات الفعّالة)");
    let r = 4;
    for (const q of m.quality) {
      section(ws, r++, `${q.title} (${q.rows.length})`, 8);
      if (q.note) { ws.getCell(r, 1).value = q.note; ws.getCell(r, 1).font = { ...base, color: { argb: argb(T.muted) } }; r++; }
      if (!q.rows.length) { ws.getCell(r, 1).value = "لا يوجد ✓"; ws.getCell(r, 1).font = { ...base, color: { argb: argb(T.teal) } }; r += 2; continue; }
      const h = ws.getRow(r++);
      h.values = ["رقم الأرشفة", "اسم الملف", "المشروع", "التصنيف", "رفعه", "تاريخ الرفع", "تفاصيل", "الرابط"];
      header(h);
      q.rows.forEach((d, i) => {
        const row = ws.getRow(r++);
        row.values = [d.archive_code, d.name, d.project, d.category, d.uploader, d.uploaded_at, d.detail, null];
        zebra(row, i);
        row.getCell(6).numFmt = DATE_FMT;
        if (d.link) link(row.getCell(8), d.link);
      });
      r++;
    }
    styleAll(ws);
  }

  // ---------- 6) دليل الترميز ----------
  {
    const ws = newSheet("دليل الترميز");
    ws.columns = [{ width: 30 }, { width: 22 }, { width: 60 }];
    titleRow(ws, "دليل ترميز أرقام الأرشفة", 3);
    let r = 3;
    kv(ws, r++, "الصيغة", m.guide.format);
    kv(ws, r++, "مثال", m.guide.example);
    r++;
    section(ws, r++, "قواعد", 3);
    for (const n of m.guide.notes) { ws.mergeCells(r, 1, r, 3); ws.getCell(r, 1).value = `• ${n}`; r++; }
    const table = (title, heads, data) => {
      r++;
      section(ws, r++, title, 3);
      const h = ws.getRow(r++);
      h.values = heads;
      header(h);
      data.forEach((d, i) => { const row = ws.getRow(r++); row.values = d; zebra(row, i); });
    };
    table("رموز المشاريع", ["المشروع", "الرمز"], m.guide.projects.map((p) => [p.name, p.code]));
    table("رموز التصنيفات", ["التصنيف", "الرمز"], m.guide.categories.map((c) => [c.name, c.code]));
    table("المصادر", ["المصدر", "المعرّف في النظام", "المعنى"], m.guide.sources.map((s) => [s.name, s.key, SOURCE_DESC[s.key] || ""]));
    styleAll(ws);
  }

  return wb;
}

const SOURCE_DESC = {
  archive: "رُفع من صفحة فهرس الأرشيف",
  task_attachment: "مرفق داخل تفاصيل مهمة",
  finance: "مرفق فاتورة أو دفعة في المالية",
  project_file: "ملف من صفحة المشروع",
  task_comment: "مرفق في شات المهمة",
  chat: "مرفق في المحادثات (العامة أو محادثة مشروع)",
  drive: "ملف في Google Drive تحت المجلد الرئيسي (من النظام أو مباشرة من Drive)",
  link: "رابط خارجي (مثل مجلد Drive أو مستند)",
  meeting: "رابط في اجتماع (تسجيل أو محضر أو مستند)",
  task_link: "رابط مضاف داخل مهمة",
};
