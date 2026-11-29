import { test } from "node:test";
import assert from "node:assert/strict";
import { inferFromDriveTrail, drivePathText, driveEntry } from "../lib/driveIndex.mjs";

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
  assert.deepEqual(inferFromDriveTrail(T("Homera", "صور قديمة"), { projects }), { project: "Homera", category: "", task_title: "" });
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
