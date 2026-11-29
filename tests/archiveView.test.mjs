import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleIndexRows, filterIndexRows, indexStats, missingFields, fmtBytes, filterOptions, permalink, EMPTY_FILTERS, annotateRows, companionMap, isUntitled } from "../lib/archiveView.mjs";
import { UNKNOWN_UPLOADER } from "../lib/archiveIndex.mjs";

const rows = [
  { id: "1", archive_code: "GCC-HOM-DSN-2026-0001", name: "logo.png", project: "Homera", category: "تصاميم", source: "archive", uploaded_by_name: "لجين", uploaded_at: "2026-11-05T10:00:00Z", size: 1000, status: "active", confidentiality: "internal", note: "النسخة النهائية" },
  { id: "2", archive_code: "GCC-SEM-FIN-2026-0002", name: "inv.pdf", project: "Seem prime", category: "مالية", source: "finance", uploaded_by_name: "سارة", uploaded_at: "2026-11-06T10:00:00Z", size: 500, status: "active", confidentiality: "finance" },
  { id: "3", archive_code: "GCC-GEN-OTH-2026-0003", name: "old.doc", project: "", category: "أخرى", source: "archive", uploaded_by_name: UNKNOWN_UPLOADER, uploaded_at: "2026-10-01T10:00:00Z", size: 200, status: "active", confidentiality: "internal" },
  { id: "4", archive_code: "GCC-ZLT-CON-2026-0004", name: "contract.pdf", project: "ZL.Tours", category: "عقود", source: "drive", uploaded_by_name: "Vulet", uploaded_at: "2026-11-20T10:00:00Z", size: 3000, status: "deleted", confidentiality: "internal" },
  { id: "5", archive_code: "GCC-HOM-INV-2026-0005", name: "فاتورة.pdf", project: "Homera", category: "فواتير", source: "drive", uploaded_by_name: "Vulet", uploaded_at: "2026-11-21T10:00:00Z", size: 10, status: "active", confidentiality: "internal" },
];

test("العميل يرى مشروعه فقط، وملفات المالية/الفواتير لمن يملك صلاحية المالية", () => {
  const client = visibleIndexRows(rows, { scopeProjects: ["Homera"], canFinance: false });
  assert.deepEqual(client.map((r) => r.id), ["1"]); // فاتورة Homera مخفية (تصنيف فواتير)
  const member = visibleIndexRows(rows, { scopeProjects: null, canFinance: false });
  assert.deepEqual(member.map((r) => r.id), ["1", "3", "4"]);
  const fin = visibleIndexRows(rows, { scopeProjects: null, canFinance: true });
  assert.equal(fin.length, 5);
  // النطاق المحدود لا يرى الملفات بلا مشروع
  assert.ok(!visibleIndexRows(rows, { scopeProjects: ["Homera", "ZL.Tours"], canFinance: true }).some((r) => r.id === "3"));
});

test("الفلاتر: الحالة الافتراضية فعّال، والمشروع والتصنيف والمصدر والرافع والتاريخ والبحث", () => {
  const ids = (f) => filterIndexRows(rows, { ...EMPTY_FILTERS, ...f }).map((r) => r.id);
  assert.deepEqual(ids({}), ["1", "2", "3", "5"]);
  assert.deepEqual(ids({ status: "deleted" }), ["4"]);
  assert.equal(ids({ status: "all" }).length, 5);
  assert.deepEqual(ids({ project: "Homera" }), ["1", "5"]);
  assert.deepEqual(ids({ project: "__none__" }), ["3"]);
  assert.deepEqual(ids({ category: "مالية" }), ["2"]);
  assert.deepEqual(ids({ source: "drive", status: "all" }), ["4", "5"]);
  assert.deepEqual(ids({ uploader: "لجين" }), ["1"]);
  assert.deepEqual(ids({ from: "2026-11-06", to: "2026-11-20", status: "all" }), ["2", "4"]);
  assert.deepEqual(ids({ q: "hom-dsn" }), ["1"]);        // رقم الأرشفة
  assert.deepEqual(ids({ q: "النهائية" }), ["1"]);       // الملاحظة
  assert.deepEqual(ids({ q: "CONTRACT", status: "all" }), ["4"]); // الاسم بلا حساسية للأحرف
  assert.deepEqual(ids({ incomplete: true }), ["3"]);
});

test("العدادات: الإجمالي والحجم وهذا الشهر وناقصة البيانات (الفعّالة فقط)", () => {
  const s = indexStats(rows, new Date("2026-11-28T12:00:00Z"));
  assert.deepEqual(s, { total: 4, size: 1710, thisMonth: 3, incomplete: 1, deleted: 1, untitled: 4, companions: 0 });
});

test("بيانات ناقصة", () => {
  assert.deepEqual(missingFields(rows[2]), ["بلا مشروع", "بلا تصنيف", "الرافع غير معروف"]);
  assert.deepEqual(missingFields(rows[0]), []);
});

test("الحجم المقروء، وخيارات الفلاتر، والرابط الدائم", () => {
  assert.equal(fmtBytes(0), "—");
  assert.equal(fmtBytes(500), "500 B");
  assert.equal(fmtBytes(1536), "1.5 KB");
  assert.equal(fmtBytes(5 * 1024 * 1024), "5.0 MB");
  assert.deepEqual(filterOptions(rows).sources, ["archive", "drive", "finance"]);
  assert.equal(permalink("https://pm.vuletmedia.com/", "abc-1"), "https://pm.vuletmedia.com/archive?file=abc-1");
});

const CAM = "seem / ZL Tours / 05-Raw Videos / ";
const camRows = () => [
  ["1", "C3907.MP4", "لقطات جولة العلا"], ["2", "C3907M01.XML", ""], ["3", "C3908.MP4", ""], ["4", "C3908M01.XML", ""],
  ["5", "C39071.XML", ""], ["6", "notes.xml", ""], ["7", "C3907.THM", ""],
].map(([id, name, title]) => ({ id, name, title, drive_path: CAM + name, source: "drive", project: "ZL.Tours", status: "active", category: "تسجيلات", uploaded_by_name: "x" }));

test("الملفات المرافقة تُربط بالفيديو في نفس المجلد وتأخذ اسمه الواضح", () => {
  const m = companionMap(camRows());
  assert.equal(m.get("2").name, "C3907.MP4");
  assert.equal(m.get("4").name, "C3908.MP4");
  assert.equal(m.get("7").name, "C3907.THM".replace(".THM", ".MP4"));
  assert.ok(!m.has("5"), "لاحقة رقمية فقط ليست مرافقة");
  assert.ok(!m.has("6"));
  // مجلد مختلف: لا ربط
  const other = [{ id: "a", name: "C1.MP4", drive_path: "seem / A / C1.MP4" }, { id: "b", name: "C1M01.XML", drive_path: "seem / B / C1M01.XML" }];
  assert.equal(companionMap(other).size, 0);
  const a = annotateRows(camRows());
  assert.equal(a[1].display_title, "لقطات جولة العلا");
  assert.equal(a[1].companion_of.name, "C3907.MP4");
  assert.equal(a[3].display_title, "");
});

test("فلتر «بدون اسم»، والمرافقة مخفية افتراضياً، والبحث بالاسم الواضح", () => {
  const a = annotateRows(camRows());
  const names = (f) => filterIndexRows(a, { ...EMPTY_FILTERS, ...f }).map((r) => r.name);
  assert.deepEqual(names({}), ["C3907.MP4", "C3908.MP4", "C39071.XML", "notes.xml"]);
  assert.deepEqual(names({ untitled: true }), ["C3908.MP4", "C39071.XML", "notes.xml"]);
  assert.equal(names({ companions: true }).length, 7);
  assert.deepEqual(names({ q: "جولة" }), ["C3907.MP4"]);
  assert.deepEqual(names({ q: "جولة", companions: true }), ["C3907.MP4", "C3907M01.XML", "C3907.THM"]);
  assert.equal(isUntitled(a[1]), false); // المرافق لا يحتاج تسمية
  const st = indexStats(a);
  assert.equal(st.untitled, 3);
  assert.equal(st.companions, 3);
});
