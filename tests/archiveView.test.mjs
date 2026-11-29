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
].map(([id, name, title]) => ({ id, name, title, drive_path: CAM + name, source: "drive", project: "ZL.Tours", status: "active", category: "تسجيلات", uploaded_by_name: "x", uploaded_at: "2026-11-29T08:00:00Z" }));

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
  assert.equal(a[1].title_kind, "named");
  assert.equal(a[1].companion_of.name, "C3907.MP4");
  // بلا اسم: الاسم التلقائي، والمرافق يأخذ اسم الفيديو التلقائي نفسه
  assert.match(a[2].display_title, /^ZL\.Tours · فيديو خام · 29 نوفمبر 2026 · 3908$/);
  assert.equal(a[2].title_kind, "auto");
  assert.equal(a[3].display_title, a[2].display_title);
});

test("فلتر «اسم تلقائي / مسمّى»، والمرافقة مخفية افتراضياً، والبحث بالاسم الواضح", () => {
  const a = annotateRows(camRows());
  const names = (f) => filterIndexRows(a, { ...EMPTY_FILTERS, ...f }).map((r) => r.name);
  assert.deepEqual(names({}), ["C3907.MP4", "C3908.MP4", "C39071.XML", "notes.xml"]);
  assert.deepEqual(names({ naming: "auto" }), ["C3908.MP4", "C39071.XML", "notes.xml"]);
  assert.deepEqual(names({ naming: "named" }), ["C3907.MP4"]);
  assert.deepEqual(names({ q: "فيديو خام" }), ["C3908.MP4", "C39071.XML", "notes.xml"]); // البحث يشمل الاسم التلقائي
  assert.equal(names({ companions: true }).length, 7);
  assert.deepEqual(names({ q: "جولة" }), ["C3907.MP4"]);
  assert.deepEqual(names({ q: "جولة", companions: true }), ["C3907.MP4", "C3907M01.XML", "C3907.THM"]);
  assert.equal(isUntitled(a[1]), false); // المرافق لا يحتاج تسمية
  const st = indexStats(a);
  assert.equal(st.untitled, 3);
  assert.equal(st.companions, 3);
});

test("الاسم التلقائي: المشروع · نوع المحتوى من المجلد · التاريخ · الرقم", async () => {
  const { autoTitle, folderLabel, fileNumber } = await import("../lib/autoTitle.mjs");
  const r = { project: "ZL Tours", name: "C3907.MP4", drive_path: "seem / ZL Tours / 05-Raw Videos / C3907.MP4", uploaded_at: "2026-12-05T08:00:00Z", captured_at: "2026-11-29T08:00:00Z" };
  assert.equal(autoTitle(r), "ZL Tours · فيديو خام · 29 نوفمبر 2026 · 3907"); // تاريخ التصوير يغلب تاريخ الرفع
  assert.equal(autoTitle({ ...r, captured_at: null }), "ZL Tours · فيديو خام · 5 ديسمبر 2026 · 3907");
  for (const [n, want] of [["05-Raw Videos", "فيديو خام"], ["02 - Final Videos", "فيديو نهائي"], ["03_Photos", "صور"], ["01-Logo", "شعار"],
    ["Drone Shots", "تصوير درون"], ["04-Edited Reels", "ريلز مونتاج"], ["07-تصاميم السوشال", "تصاميم السوشال"], ["Alula", "Alula"]]) assert.equal(folderLabel(n), want, n);
  // بلا مجلد دال (تحت المشروع مباشرة): من نوع الملف، والرقم من رقم الأرشفة إن لم يكن في الاسم
  assert.equal(autoTitle({ project: "Homera", name: "logo.png", drive_path: "seem / Homera / logo.png", uploaded_at: "2026-01-05T08:00:00Z", archive_code: "GCC-HOM-DSN-2026-0042" }), "Homera · صورة · 5 يناير 2026 · 0042");
  assert.equal(fileNumber("IMG_20261129_0042.JPG"), "0042");
});

test("روابط المهام والاجتماعات: الاسم التلقائي من المهمة/الاجتماع، وعمود الملف يعرض نوع الرابط أو ملف Drive المرتبط", async () => {
  const { linkLabel, driveIdFromUrl } = await import("../lib/autoTitle.mjs");
  const at = "2026-11-29T09:00:00Z";
  const rows = [
    { id: "t1", source: "task_link", project: "JAZ Chocolate", task_title: "فديو 1 نكهة الفل", archive_code: "GCC-JAZ-TSK-2026-1291", uploaded_at: at,
      name: "https://drive.google.com/file/d/1AbCdEfGh/view?usp=sharing", url: "https://drive.google.com/file/d/1AbCdEfGh/view?usp=sharing", status: "active" },
    { id: "t2", source: "task_link", project: "JAZ Chocolate", task_title: "فديو 1 نكهة الفل", uploaded_at: at,
      name: "https://drive.google.com/file/d/DRV777/view", url: "https://drive.google.com/file/d/DRV777/view", status: "active" },
    { id: "t3", source: "task_link", project: "Homera", task_title: "صفحة الهبوط", uploaded_at: at, name: "التصميم النهائي", url: "https://www.figma.com/design/x", status: "active" },
    { id: "m1", source: "meeting", project: "ZL.Tours", note: "اجتماع تخطيط رحلة العلا مع فريق التصوير", uploaded_at: at, name: "https://docs.google.com/document/d/9xYz12/edit", url: "https://docs.google.com/document/d/9xYz12/edit", status: "active" },
    { id: "d1", source: "drive", source_ref: "DRV777", project: "JAZ Chocolate", name: "JAZ_Fol_Final_v2.mp4", archive_code: "GCC-JAZ-REC-2026-0103", uploaded_at: at, status: "active", title: "إعلان نكهة الفل" },
  ];
  const a = Object.fromEntries(annotateRows(rows).map((r) => [r.id, r]));
  assert.equal(a.t1.display_title, "JAZ Chocolate · فديو 1 نكهة الفل · 29 نوفمبر 2026");
  assert.equal(a.t1.file_label, "رابط Google Drive");
  assert.equal(a.t1.url, rows[0].url); // الرابط الكامل باقٍ لزر الفتح
  assert.equal(a.t2.file_label, "JAZ_Fol_Final_v2.mp4"); // ملف Drive موجود في الفهرس
  assert.equal(a.t2.file_label_sub, "رابط Google Drive");
  assert.equal(a.t2.linked_drive.archive_code, "GCC-JAZ-REC-2026-0103");
  assert.equal(a.t3.display_title, "Homera · التصميم النهائي · 29 نوفمبر 2026"); // للرابط عنوان: يُستخدم
  assert.equal(a.t3.file_label, "التصميم النهائي");
  assert.ok(a.m1.display_title.startsWith("ZL.Tours · اجتماع تخطيط"));
  assert.ok(a.m1.display_title.length <= 52, a.m1.display_title);
  assert.equal(a.m1.title_full, "ZL.Tours · اجتماع تخطيط رحلة العلا مع فريق التصوير · 29 نوفمبر 2026");
  assert.equal(a.m1.file_label, "مستند Google");
  assert.equal(a.d1.display_title, "إعلان نكهة الفل"); // اسم الموظف لا يُمس
  assert.equal(linkLabel("https://www.example.com/a"), "رابط example.com");
  assert.equal(linkLabel("https://drive.google.com/drive/folders/abc"), "مجلد Google Drive");
  assert.equal(driveIdFromUrl("https://drive.google.com/open?id=ABCDEF12"), "ABCDEF12");
  assert.equal(driveIdFromUrl("https://evil.com/file/d/ABCDEF12"), "");
});

test("الاسم التلقائي ≤ ~50 حرفاً: نوع المجلد المعروف يغلب، والمجلد الوصفي أول جزء قبل «-»", async () => {
  const { autoTitleParts, folderKind } = await import("../lib/autoTitle.mjs");
  const at = "2026-11-29T09:00:00Z";
  const desc = autoTitleParts({ project: "ZL.Tours", name: "C3907.MP4", drive_path: "seem / ZL.Tours / شيف جورج - زل - قنيف / C3907.MP4", uploaded_at: at });
  assert.equal(desc.short, "ZL.Tours · شيف جورج · 29 نوفمبر 2026 · 3907");
  assert.equal(desc.full, "ZL.Tours · شيف جورج - زل - قنيف · 29 نوفمبر 2026 · 3907"); // الاسم الكامل للتلميح
  // نوع معروف في مجلد أعلى يغلب المجلد الوصفي الأقرب
  assert.equal(autoTitleParts({ project: "ZL.Tours", name: "C3908.MP4", drive_path: "seem / ZL.Tours / 05-Raw Videos / شيف جورج - زل - قنيف / C3908.MP4", uploaded_at: at }).short,
    "ZL.Tours · فيديو خام · 29 نوفمبر 2026 · 3908");
  assert.deepEqual(folderKind("05-Raw Videos"), { label: "فيديو خام", known: true });
  assert.deepEqual(folderKind("شيف جورج - زل - قنيف"), { label: "شيف جورج", known: false, full: "شيف جورج - زل - قنيف" });
  // مشروع ومجلد طويلان: يُختصر المشروع أولاً ثم الوصف، والنوع المعروف لا يُقصّ
  const long = autoTitleParts({ project: "مزرعة قنيف الزراعية الكبرى", name: "IMG_1234.JPG", drive_path: "seem / مزرعة قنيف الزراعية الكبرى / Behind the scenes / IMG_1234.JPG", uploaded_at: at });
  assert.ok(long.short.length <= 50, long.short);
  assert.match(long.short, /كواليس/);
  assert.ok(long.full.includes("مزرعة قنيف الزراعية الكبرى"));
});
