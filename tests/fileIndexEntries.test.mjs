import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceOfFileRow, entryFromFileRow, entriesFromMessage, activityLabel, driveIdOf } from "../lib/fileIndexEntries.mjs";

test("مصدر الملف حسب مكان رفعه", () => {
  assert.equal(sourceOfFileRow({ category: "تصاميم" }), "archive");
  assert.equal(sourceOfFileRow({ category: "مرفق مهمة", task_id: "t1" }), "task_attachment");
  assert.equal(sourceOfFileRow({ category: "مالية", ref: "invoice:5" }), "finance");
  assert.equal(sourceOfFileRow({ ref: "payment:9", category: "" }), "finance");
  assert.equal(sourceOfFileRow({ category: "ملف مشروع" }), "project_file");
  assert.equal(sourceOfFileRow({ kind: "link", category: "Google Drive" }), "link");
  // رابط مالي يبقى مالياً (السرية أهم من نوع التخزين)
  assert.equal(sourceOfFileRow({ kind: "link", category: "مالية" }), "finance");
});

test("صف الفهرس لملف مرفوع في التخزين", () => {
  const e = entryFromFileRow({ id: "f1", kind: "file", name: "شعار.png", path: "abc_logo.png", size: 1200, mime: "image/png",
    project: "Homera", category: "مرفق مهمة", note: "تصميم الشعار", task_id: "t9", created_at: "2026-11-01T10:00:00Z",
    uploaded_by: "لجين", uploaded_by_email: "l@x.com" });
  assert.equal(e.source, "task_attachment");
  assert.equal(e.source_ref, "f1");
  assert.equal(e.storage, "supabase");
  assert.equal(e.storage_path, "abc_logo.png");
  assert.equal(e.task_id, "t9");
  assert.equal(e.task_title, "تصميم الشعار");
  assert.equal(e.uploaded_by_name, "لجين");
  assert.equal(e.status, "active");
});

test("صف الفهرس لرابط وللمالية وللحذف", () => {
  const l = entryFromFileRow({ id: "l1", kind: "link", name: "مجلد", url: "https://drive.google.com/x", project: "ZL.Tours", category: "Google Drive" });
  assert.equal(l.storage, "external");
  assert.equal(l.url, "https://drive.google.com/x");
  assert.equal(l.storage_path, "");
  const f = entryFromFileRow({ id: "x", name: "inv.pdf", path: "p", category: "مالية", ref: "invoice:12", note: "فاتورة نوفمبر" });
  assert.equal(f.source, "finance");
  assert.equal(f.note, "فاتورة نوفمبر · invoice:12");
  assert.equal(entryFromFileRow({ id: "x", name: "a" }, { status: "deleted" }).status, "deleted");
});

test("مرفقات الرسائل: صف لكل مرفق برقم ثابت <id>#<ترتيب المرفق>", () => {
  const msg = { id: "c7", author: "أمل", author_role: "member", created_at: "2026-11-02T09:00:00Z",
    attachments: [{ name: "a.pdf", size: 10, mime: "application/pdf", path: "comments/t1/a.pdf" }, { name: "b.png", size: 5, path: "comments/t1/b.png" }] };
  const rows = entriesFromMessage("task_comment", msg, { project: "Homera", task_id: "t1", task_title: "المهمة", channelLabel: "شات المهمة" });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.source_ref), ["c7#0", "c7#1"]);
  assert.equal(rows[0].category, "محادثة");
  assert.equal(rows[0].project, "Homera");
  assert.equal(rows[0].task_title, "المهمة");
  assert.equal(rows[0].uploaded_by_name, "أمل");
  assert.equal(rows[1].storage_path, "comments/t1/b.png");
  assert.deepEqual(entriesFromMessage("chat", { id: "m1", attachments: [] }), []);
  assert.deepEqual(entriesFromMessage("chat", { id: "m1" }), []);
  assert.equal(entriesFromMessage("chat", msg, { status: "deleted" })[0].status, "deleted");
});

test("نص سجل الأنشطة = رقم الأرشفة + الاسم", () => {
  assert.equal(activityLabel({ archive_code: "GCC-HOM-DSN-2026-0042", name: "logo.png" }), "GCC-HOM-DSN-2026-0042 — logo.png");
  assert.equal(activityLabel({ name: "logo.png" }), "logo.png");
});

test("ملف مرفوع لمجلد المشروع في Drive (kind=drive) = صف drive واحد بمعرّف Drive (لا يتكرر مع تسجيل Drive)", () => {
  const row = { id: "f9", kind: "drive", name: "عقد.pdf", path: "drive:1AbC", url: "https://drive.google.com/file/d/1AbC/view", project: "Homera", category: "عقود", uploaded_by: "لجين" };
  assert.equal(driveIdOf(row), "1AbC");
  assert.equal(sourceOfFileRow(row), "drive");
  const e = entryFromFileRow(row);
  assert.equal(e.source, "drive");
  assert.equal(e.source_ref, "1AbC");
  assert.equal(e.drive_file_id, "1AbC");
  assert.equal(e.storage, "drive");
  assert.equal(e.url, row.url);
  assert.equal(e.project, "Homera");
  assert.equal(e.uploaded_by_name, "لجين");
});
