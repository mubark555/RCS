import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectCode, categoryCode, formatArchiveCode, parseArchiveCode, autoProjectCode,
  confidentialityFor, projectCodeTable, ARCHIVE_CODE_RE,
} from "../lib/archiveIndex.mjs";

// نفس الحالات التي اختُبرت على دوال Postgres (archive_project_code / archive_category_code / next_archive_code)
test("رقم الأرشفة بالصيغة GCC-<مشروع>-<تصنيف>-<سنة>-<تسلسل>", () => {
  assert.equal(formatArchiveCode({ project: "Homera", category: "تصاميم", year: 2026, seq: 42 }), "GCC-HOM-DSN-2026-0042");
  assert.equal(formatArchiveCode({ project: "ZL Tours", category: "عقود", year: 2026, seq: 2 }), "GCC-ZLT-CON-2026-0002");
  assert.equal(formatArchiveCode({ project: "", source: "chat", year: 2026, seq: 3 }), "GCC-GEN-CHT-2026-0003");
  assert.equal(formatArchiveCode({ project: "Seem prime", category: "مالية", year: 2026, seq: 4 }), "GCC-SEM-FIN-2026-0004");
  // بعد 9999 لا يُقطع الرقم
  assert.equal(formatArchiveCode({ project: "Homera", category: "عروض", year: 2026, seq: 12345 }), "GCC-HOM-PRS-2026-12345");
  assert.match(formatArchiveCode({ project: "Qanif", category: "محاضر", year: 2026, seq: 1 }), ARCHIVE_CODE_RE);
});

test("رموز المشاريع: تطابق الأسماء بغض النظر عن النقاط والمسافات وحالة الأحرف", () => {
  assert.equal(projectCode("ZL.Tours"), "ZLT");
  assert.equal(projectCode("zl-tours"), "ZLT");
  assert.equal(projectCode("SEEM Prime"), "SEM");
  assert.equal(projectCode("Jaz chocolate"), "JAZ");
  assert.equal(projectCode("eat plus"), "EAT");
  assert.equal(projectCode("Qanif"), "QNF");
  assert.equal(projectCode(""), "GEN");
  assert.equal(projectCode("عام"), "GEN"); // مجلد Drive الافتراضي لملفات بلا مشروع
});

test("رمز تلقائي لمشروع جديد من أول 3 أحرف لاتينية", () => {
  assert.equal(projectCode("New Project X"), "NEW");
  assert.equal(autoProjectCode("Ab"), "ABX");
  assert.equal(projectCode("مشروع عربي"), "PRJ");
});

test("تخصيص رموز المشاريع من الإعدادات يتقدم على الافتراضي، والرمز غير الصالح يُتجاهل", () => {
  const ov = { "New Project X": "NPX", Homera: "hmr", "ZL Tours": "z!" };
  assert.equal(projectCode("new project x", ov), "NPX");
  assert.equal(projectCode("Homera", ov), "HMR");
  assert.equal(projectCode("ZL.Tours", ov), "ZLT");
});

test("رموز التصنيفات، ومن المصدر إن لم يكن التصنيف معروفاً", () => {
  const expected = { عقود: "CON", تصاميم: "DSN", عروض: "PRS", تقارير: "RPT", فواتير: "INV", محاضر: "MIN",
    تسجيلات: "REC", أخرى: "OTH", "مرفق مهمة": "TSK", "ملف مشروع": "PRJ", مالية: "FIN", محادثة: "CHT" };
  for (const [cat, code] of Object.entries(expected)) assert.equal(categoryCode(cat), code, cat);
  assert.equal(categoryCode("Google Drive", "link"), "OTH");
  assert.equal(categoryCode("", "task_attachment"), "TSK");
  assert.equal(categoryCode("", "task_comment"), "CHT");
  assert.equal(categoryCode("", "finance"), "FIN");
});

test("قراءة رقم الأرشفة", () => {
  assert.deepEqual(parseArchiveCode("GCC-HOM-DSN-2026-0042"), { project: "HOM", category: "DSN", year: 2026, seq: 42 });
  assert.equal(parseArchiveCode("HOM-2026-1"), null);
});

test("السرية: الفواتير والمالية = finance دائماً", () => {
  assert.equal(confidentialityFor({ source: "finance" }), "finance");
  assert.equal(confidentialityFor({ source: "archive", category: "فواتير", confidentiality: "public" }), "finance");
  assert.equal(confidentialityFor({ source: "drive", category: "مالية" }), "finance");
  assert.equal(confidentialityFor({ source: "archive", category: "تصاميم" }), "internal");
  assert.equal(confidentialityFor({ source: "archive", confidentiality: "public" }), "public");
});

test("جدول رموز المشاريع بلا تكرار للأسماء المتشابهة", () => {
  const t = projectCodeTable(["ZL.Tours", "Homera", "Brand New"]);
  assert.equal(t.filter((r) => r.code === "ZLT").length, 1);
  assert.ok(t.some((r) => r.name === "ZL.Tours" && r.code === "ZLT")); // اسم النظام لا الافتراضي
  assert.ok(t.some((r) => r.name === "Brand New" && r.code === "BRA"));
  assert.deepEqual(t.at(-1), { name: "بدون مشروع", code: "GEN" });
});
