import { test } from "node:test";
import assert from "node:assert/strict";
import { inferFromDriveTrail, drivePathText, driveEntry, categoryFromFolderName, categoryFromFileType } from "../lib/driveIndex.mjs";

const T = (...names) => names.map((n, i) => ({ id: `id_${i}_${n}`, name: n }));
const projects = ["Homera", "ZL.Tours", "Seem prime", "Jaz chocolate", "eat plus", "مزرعة قنيف"];

test("المشروع والتصنيف من <المشروع>/<التصنيف>", () => {
  assert.deepEqual(inferFromDriveTrail(T("Homera", "تصاميم"), { projects }), { project: "Homera", category: "تصاميم", task_title: "" });
  // اسم مجلد Drive يختلف عن اسم المشروع في النظام بالنقاط/المسافات/الأحرف
  assert.equal(inferFromDriveTrail(T("ZL Tours", "عقود"), { projects }).project, "ZL.Tours");
  assert.equal(inferFromDriveTrail(T("SEEM Prime", "فواتير"), { projects }).project, "Seem prime");
  assert.equal(inferFromDriveTrail(T("JAZ Chocolate"), { projects }).project, "Jaz chocolate");
});

test("المهمة من <المشروع>/المهام/<اسم المهمة>", () => {
  assert.deepEqual(inferFromDriveTrail(T("Homera", "المهام", "تصميم الشعار", "مسودات"), { projects }),
    { project: "Homera", category: "مرفق مهمة", task_title: "تصميم الشعار" });
});

test("مجلد مشروع مربوط (drive_map) يتقدم على الاسم", () => {
  const trail = [{ id: "F_QANIF", name: "Qanif" }, { id: "x", name: "عروض" }];
  assert.equal(inferFromDriveTrail(trail, { projects, projectMap: { "مزرعة قنيف": "F_QANIF" } }).project, "مزرعة قنيف");
  // بدون ربط ولا مطابقة: اسم المجلد كما هو
  assert.equal(inferFromDriveTrail(trail, { projects }).project, "Qanif");
});

test("مجلدات غير مصنفة، والمجلد العام، والجذر", () => {
  assert.deepEqual(inferFromDriveTrail(T("Homera", "متفرقات"), { projects }), { project: "Homera", category: "", task_title: "" });
  assert.deepEqual(inferFromDriveTrail(T("Homera", "صور قديمة"), { projects }), { project: "Homera", category: "تصاميم", task_title: "" });
  assert.deepEqual(inferFromDriveTrail(T("عام", "تقارير"), { projects }), { project: "", category: "تقارير", task_title: "" });
  assert.deepEqual(inferFromDriveTrail([], { projects }), { project: "", category: "", task_title: "" });
  assert.deepEqual(inferFromDriveTrail(T("الأرشيف", "فهارس شهرية"), { projects }), { project: "", category: "تقارير", task_title: "" });
});

test("المسار النصي", () => {
  assert.equal(drivePathText("seem", T("Homera", "تصاميم"), "logo.png"), "seem / Homera / تصاميم / logo.png");
  assert.equal(drivePathText("seem", [], "a.pdf"), "seem / a.pdf");
});

test("صف الفهرس من بيانات Drive API", () => {
  const f = { id: "1AbC", name: "عقد.pdf", mimeType: "application/pdf", size: "2048", md5Checksum: "abc123",
    createdTime: "2026-11-20T08:00:00.000Z", webViewLink: "https://drive.google.com/file/d/1AbC/view",
    lastModifyingUser: { displayName: "Vulet Manager", emailAddress: "vuletmanager@gmail.com" } };
  const e = driveEntry(f, { trail: T("Homera", "عقود"), rootName: "seem", projects });
  assert.equal(e.source, "drive");
  assert.equal(e.source_ref, "1AbC");
  assert.equal(e.drive_file_id, "1AbC");
  assert.equal(e.size, 2048);
  assert.equal(e.checksum, "abc123");
  assert.equal(e.project, "Homera");
  assert.equal(e.category, "عقود");
  assert.equal(e.drive_path, "seem / Homera / عقود / عقد.pdf");
  assert.equal(e.uploaded_at, "2026-11-20T08:00:00.000Z");
  assert.equal(e.uploaded_by_name, "Vulet Manager"); // رُفع من Drive مباشرة: آخر من عدّله
  assert.equal(e.status, "active");
  // رُفع من النظام: الرافع هو المستخدم المسجّل دخوله
  const e2 = driveEntry(f, { trail: T("Homera", "عقود"), uploader: { name: "لجين", email: "l@x.com", role: "member" } });
  assert.equal(e2.uploaded_by_name, "لجين");
  assert.equal(driveEntry({ ...f, trashed: true }).status, "deleted");
});

test("التصنيف من اسم المجلد (عربي/إنجليزي، مع «ال» والأرقام)", () => {
  const cases = { "تصاميم السوشال": "تصاميم", "Videos 2026": "تسجيلات", "العقود": "عقود", "فيديوهات": "تسجيلات",
    "Social Media Posts": "تصاميم", "Logo Final": "تصاميم", "عروض الأسعار": "عروض", "Raw Footage": "تسجيلات",
    "Invoices": "فواتير", "محاضر الاجتماعات": "محاضر", "تقارير شهرية": "تقارير", "مستندات": "مستندات",
    "التسويق": "", "المعرض": "", "": "" };
  for (const [name, want] of Object.entries(cases)) assert.equal(categoryFromFolderName(name), want, name);
});

test("التصنيف من نوع الملف: صورة/فيديو/عرض/جدول/مستند", () => {
  assert.equal(categoryFromFileType("a.MP4", ""), "تسجيلات");
  assert.equal(categoryFromFileType("voice.m4a", ""), "تسجيلات");
  assert.equal(categoryFromFileType("x", "image/png"), "تصاميم");
  assert.equal(categoryFromFileType("logo.psd", ""), "تصاميم");
  assert.equal(categoryFromFileType("deck", "application/vnd.google-apps.presentation"), "عروض");
  assert.equal(categoryFromFileType("s", "application/vnd.google-apps.spreadsheet"), "تقارير");
  assert.equal(categoryFromFileType("brief.pdf", "application/pdf"), "مستندات");
  assert.equal(categoryFromFileType("Doc", "application/vnd.google-apps.document"), "مستندات");
  assert.equal(categoryFromFileType("q.zip", "application/zip"), "");
});

test("أقرب مجلد تصنيف للملف يغلب، ثم نوع الملف، وبلا استنتاج لا يُرسل تصنيف", () => {
  const H = { id: "H", name: "Homera" };
  const ctx = { projects: ["Homera"] };
  assert.equal(inferFromDriveTrail([H, { id: "a", name: "التسويق" }, { id: "b", name: "فيديوهات" }], ctx).category, "تسجيلات");
  assert.equal(inferFromDriveTrail([H, { id: "a", name: "تصاميم" }, { id: "b", name: "Videos" }], ctx).category, "تسجيلات");
  assert.equal(inferFromDriveTrail([H, { id: "t", name: "المهام" }, { id: "x", name: "فيديو الإطلاق" }], ctx).category, "مرفق مهمة");
  // بلا مجلد تصنيف: نوع الملف
  const e = driveEntry({ id: "1", name: "clip.mov", mimeType: "video/quicktime" }, { trail: [H, { id: "a", name: "التسويق" }], ...ctx });
  assert.equal(e.category, "تسجيلات");
  assert.equal(e.project, "Homera");
  // مجلد التصنيف يغلب نوع الملف
  assert.equal(driveEntry({ id: "2", name: "contract.png", mimeType: "image/png" }, { trail: [H, { id: "c", name: "عقود" }], ...ctx }).category, "عقود");
  // لا استنتاج: لا مفتاح category (لا يمسح تصنيفاً موجوداً في الفهرس)
  assert.ok(!("category" in driveEntry({ id: "3", name: "x.zip", mimeType: "application/zip" }, { trail: [H], ...ctx })));
});

test("تاريخ التصوير: EXIF للصور، وإلا آخر تعديل الأقدم من الرفع، وإلا لا شيء", async () => {
  const { capturedAt } = await import("../lib/driveIndex.mjs");
  assert.equal(capturedAt({ imageMediaMetadata: { time: "2026:11:29 10:12:00" } }), "2026-11-29T07:12:00.000Z");
  assert.equal(capturedAt({ createdTime: "2026-12-05T08:00:00Z", modifiedTime: "2026-11-29T06:00:00Z" }), "2026-11-29T06:00:00.000Z");
  assert.equal(capturedAt({ createdTime: "2026-12-05T08:00:00Z", modifiedTime: "2026-12-06T06:00:00Z" }), "");
});
