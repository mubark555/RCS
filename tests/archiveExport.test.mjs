import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { buildExportModel, writeWorkbook, exportFileName, monthlyFileName, toExcelDate, describeFilters, filtersText, THEME } from "../lib/archiveExport.mjs";
import { visibleIndexRows, filterIndexRows, EMPTY_FILTERS } from "../lib/archiveView.mjs";
import { UNKNOWN_UPLOADER } from "../lib/archiveIndex.mjs";

const R = (o) => ({ status: "active", confidentiality: "internal", size: 100, uploaded_at: "2026-11-01T09:00:00Z", uploaded_by_name: "لجين", uploaded_by_role: "member", ...o });
const rows = [
  R({ id: "a", archive_code: "GCC-HOM-DSN-2026-0001", name: "logo.png", ext: "png", project: "Homera", category: "تصاميم", source: "archive", checksum: "m1" }),
  R({ id: "b", archive_code: "GCC-HOM-DSN-2026-0002", name: "logo-copy.png", project: "Homera", category: "تصاميم", source: "drive", checksum: "m1", drive_path: "seem / Homera / تصاميم / logo-copy.png", uploaded_at: "2026-11-02T09:00:00Z" }),
  R({ id: "c", archive_code: "GCC-GEN-OTH-2026-0003", name: "old.doc", project: "", category: "أخرى", source: "archive", uploaded_by_name: UNKNOWN_UPLOADER, size: 0 }),
  R({ id: "d", archive_code: "GCC-ZLT-CON-2026-0004", name: "contract.pdf", project: "ZL.Tours", category: "عقود", source: "archive", status: "deleted", deleted_by: "أمل", deleted_at: "2026-11-10T12:00:00Z" }),
  R({ id: "e", archive_code: "GCC-SEM-FIN-2026-0005", name: "inv.pdf", project: "Seem prime", category: "مالية", source: "finance", confidentiality: "finance" }),
  R({ id: "f", archive_code: "GCC-HOM-CON-2026-0006", name: "same.pdf", size: 777, project: "Homera", category: "عقود", source: "archive" }),
  R({ id: "g", archive_code: "GCC-ZLT-CON-2026-0007", name: "same.pdf", size: 777, project: "ZL.Tours", category: "عقود", source: "drive" }),
];
const ctx = { exportedBy: "خالد", now: new Date("2026-11-28T20:30:00Z"), origin: "https://pm.vuletmedia.com", projectNames: ["Homera", "ZL.Tours"],
  lastSync: { finished_at: "2026-11-27T10:00:00Z", drive_new: [{ archive_code: "GCC-HOM-DSN-2026-0002" }, { archive_code: "GCC-SEM-FIN-2026-0005" }] } };

test("اسم الملف بتاريخ الرياض، والنسخة الشهرية", () => {
  assert.equal(exportFileName(new Date("2026-11-28T22:30:00Z")), "فهرس-أرشيف-GCC-2026-11-29.xlsx"); // بعد منتصف الليل بالرياض
  assert.equal(monthlyFileName(2026, 3), "فهرس-أرشيف-GCC-2026-03.xlsx");
});

test("التاريخ يُخزَّن كتاريخ Excel حقيقي بتوقيت الرياض", () => {
  const d = toExcelDate("2026-11-01T09:00:00Z");
  assert.ok(d instanceof Date);
  assert.equal(d.toISOString(), "2026-11-01T12:00:00.000Z"); // 12:00 بالرياض
  assert.equal(toExcelDate(""), null);
});

test("وصف الفلاتر بالعربي", () => {
  assert.deepEqual(describeFilters(EMPTY_FILTERS), [["الحالة", "فعّال"]]);
  assert.equal(filtersText({ ...EMPTY_FILTERS, project: "__none__", source: "drive", status: "all", from: "2026-11-01" }),
    "المشروع: بدون مشروع، المصدر: Google Drive، من تاريخ: 2026-11-01، الحالة: الكل");
});

test("صفوف التصدير تطبّق الصلاحيات والفلاتر نفسها (العميل لا يرى المالية ولا المشاريع الأخرى)", () => {
  const client = filterIndexRows(visibleIndexRows(rows, { scopeProjects: ["Homera"], canFinance: false }), { ...EMPTY_FILTERS, status: "all" });
  const m = buildExportModel(client, ctx);
  assert.deepEqual(m.main.map((x) => x.archive_code), ["GCC-HOM-DSN-2026-0002", "GCC-HOM-CON-2026-0006", "GCC-HOM-DSN-2026-0001"]);
  // ملف Drive المالي من آخر مزامنة لا يظهر لمن لا يراه
  const q = m.quality.find((x) => x.title.startsWith("ملفات Drive"));
  assert.deepEqual(q.rows.map((r) => r.archive_code), ["GCC-HOM-DSN-2026-0002"]);
});

test("نموذج التصدير: الفهرس الرئيسي والملخص وحسب المشروع وسجل الحذف وملاحظات الجودة", () => {
  const m = buildExportModel(rows, { ...ctx, filters: { ...EMPTY_FILTERS, status: "all" } });
  assert.equal(m.totals.count, 7);
  assert.equal(m.totals.active, 6);
  assert.equal(m.totals.deleted, 1);
  const first = m.main[0];
  assert.equal(first.n, 1);
  assert.equal(first.link, "https://pm.vuletmedia.com/archive?file=b"); // الأحدث رفعاً أولاً
  assert.equal(m.main.find((x) => x.archive_code.endsWith("0004")).deleted, true);
  assert.equal(m.main.find((x) => x.archive_code.endsWith("0001")).ext, "PNG");
  assert.equal(m.main.find((x) => x.archive_code.endsWith("0001")).role, "عضو");
  assert.deepEqual(m.byProject.map((p) => [p.key, p.count]), [["Homera", 3], ["ZL.Tours", 2], ["بدون مشروع", 1], ["Seem prime", 1]]);
  const hom = m.matrix.find((x) => x.project === "Homera");
  assert.equal(hom.counts["تصاميم"], 2);
  assert.equal(hom.counts["عقود"], 1);
  assert.equal(hom.total, 3);
  assert.deepEqual(m.deletions.map((d) => [d.archive_code, d.deleted_by]), [["GCC-ZLT-CON-2026-0004", "أمل"]]);
  const q = Object.fromEntries(m.quality.map((x) => [x.title.split(" (")[0], x.rows.map((r) => r.archive_code)]));
  assert.deepEqual(q["ملفات بلا مشروع"], ["GCC-GEN-OTH-2026-0003"]);
  assert.deepEqual(q["ملفات بلا تصنيف أو تصنيفها «أخرى»"], ["GCC-GEN-OTH-2026-0003"]);
  assert.deepEqual(q["ملفات رافعها غير معروف"], ["GCC-GEN-OTH-2026-0003"]);
  // تكرارات: نفس البصمة (a,b) + نفس الاسم والحجم (f,g)
  assert.deepEqual(q["تكرارات محتملة"].sort(), ["GCC-HOM-CON-2026-0006", "GCC-HOM-DSN-2026-0001", "GCC-HOM-DSN-2026-0002", "GCC-ZLT-CON-2026-0007"]);
  assert.ok(m.guide.projects.some((p) => p.name === "ZL.Tours" && p.code === "ZLT"));
  assert.equal(m.guide.categories.length, 13); // + مستندات (DOC);
});

test("المصنّف: 6 شيتات RTL، صف عناوين مثبت، autofilter، تاريخ حقيقي، رابط قابل للضغط، عمود البايت مخفي", async () => {
  const m = buildExportModel(rows, { ...ctx, filters: { ...EMPTY_FILTERS, status: "all" } });
  const wb = writeWorkbook(ExcelJS, m, { primary: "#3f8e7f" });
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf);
  assert.deepEqual(back.worksheets.map((w) => w.name), ["الملخص", "الفهرس الرئيسي", "حسب المشروع", "سجل الحذف", "ملاحظات الجودة", "دليل الترميز"]);
  for (const ws of back.worksheets) assert.equal(ws.views[0].rightToLeft, true, ws.name);

  const main = back.getWorksheet("الفهرس الرئيسي");
  assert.equal(main.views[0].state, "frozen");
  assert.equal(main.views[0].ySplit, 1);
  assert.ok(main.autoFilter, "autofilter");
  const headers = main.getRow(1).values.slice(1);
  assert.deepEqual(headers, ["م", "رقم الأرشفة", "الاسم الواضح", "نوع الاسم", "اسم الملف", "الامتداد", "الحجم", "الحجم (بايت)", "المشروع", "التصنيف", "المصدر",
    "المهمة المرتبطة", "رفعه", "الدور", "تاريخ الرفع", "مسار Drive", "رابط الفتح", "السرية", "الحالة", "ملاحظات"]);
  assert.equal(main.getColumn(8).hidden, true);
  assert.equal(main.rowCount, rows.length + 1);
  const r2 = main.getRow(2);
  assert.ok(r2.getCell(15).value instanceof Date, "تاريخ الرفع Date");
  assert.equal(r2.getCell(15).numFmt, "dd/mm/yyyy hh:mm");
  assert.match(r2.getCell(17).value.hyperlink, /^https:\/\/pm\.vuletmedia\.com\/archive\?file=/);
  assert.equal(r2.getCell(17).value.text, "فتح");
  assert.equal(main.getRow(1).getCell(1).fill.fgColor.argb, "FF3F8E7F"); // لون الهوية الممرَّر
  assert.equal(main.getRow(1).getCell(1).font.name, "Cairo");
  const delRow = [...Array(rows.length).keys()].map((i) => main.getRow(i + 2)).find((r) => r.getCell(2).value === "GCC-ZLT-CON-2026-0004");
  assert.equal(delRow.getCell(3).font.italic, true); // المحذوف باهت

  const sum = back.getWorksheet("الملخص");
  const flat = [];
  sum.eachRow((r) => flat.push(r.values.slice(1).map((v) => (v instanceof Date ? "DATE" : v)).join("|")));
  assert.ok(flat.some((l) => l.startsWith("صدّره|خالد")));
  assert.ok(flat.some((l) => l.startsWith("تاريخ ووقت التصدير|DATE")));
  assert.ok(flat.some((l) => l.startsWith("عدد الملفات|7")));
  assert.ok(flat.some((l) => l.startsWith("Homera|3")));

  const guide = back.getWorksheet("دليل الترميز");
  const g = [];
  guide.eachRow((r) => g.push(r.values.slice(1).join("|")));
  assert.ok(g.includes("تصاميم|DSN"));
  assert.ok(g.includes("ZL.Tours|ZLT"));
});

test("ألوان الهوية الافتراضية مطابقة لـ globals.css", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const root = css.slice(0, css.indexOf("}"));
  const v = (name) => (root.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`)) || [])[1]?.toLowerCase();
  assert.equal(THEME.primary, v("primary"));
  assert.equal(THEME.primary2, v("primary-2"));
  assert.equal(THEME.primarySoft, v("primary-soft"));
  assert.equal(THEME.ink, v("ink"));
  assert.equal(THEME.surface2, v("surface-2"));
  assert.equal(THEME.border, v("border"));
  assert.equal(THEME.teal, v("teal"));
  assert.equal(THEME.muted, v("muted"));
});
