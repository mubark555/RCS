import { test } from "node:test";
import assert from "node:assert/strict";
import { runSyncStep, newRun, inferUploader, summarize, summaryLabel, BATCH, FOLDER_MIME } from "../lib/archiveSync.mjs";
import { UNKNOWN_UPLOADER } from "../lib/archiveIndex.mjs";

// قاعدة بيانات وهمية تحاكي file_index_upsert_many / file_index_mark_missing
function fakeDb({ files = [], comments = [], chat = [], tasks = [], projects = [], activity = [], chatMissing = false, failRefs = [] } = {}) {
  const index = new Map(); // `${source}|${ref}` → row
  const seen = new Map();  // run → Set
  let seq = 0;
  const slice = (arr, off, n) => arr.slice(off, off + n);
  return {
    index, calls: { upsert: 0 },
    listFiles: async (o, n) => slice(files, o, n),
    listComments: async (o, n) => slice(comments, o, n),
    listChat: async (o, n) => { if (chatMissing) throw Object.assign(new Error("relation chat_messages does not exist"), { missingTable: true }); return slice(chat, o, n); },
    tasksByIds: async (ids) => tasks.filter((t) => ids.includes(String(t.id))),
    tasksByTitles: async (ts) => tasks.filter((t) => ts.includes(t.task)),
    projectsByIds: async (ids) => projects.filter((p) => ids.includes(String(p.id))),
    activitiesBetween: async () => activity,
    upsertMany: async (entries, run) => {
      const res = { inserted: 0, updated: 0, unchanged: 0, errors: [], inserted_rows: [] };
      const s = seen.get(run) || new Set(); seen.set(run, s);
      for (const e of entries) {
        const k = `${e.source}|${e.source_ref}`;
        s.add(k);
        if (failRefs.includes(e.source_ref)) { res.errors.push({ source: e.source, source_ref: e.source_ref, error: "boom" }); continue; }
        const old = index.get(k);
        if (!old) {
          const row = { ...e, status: e.status || "active", archive_code: `GCC-T-${++seq}` };
          index.set(k, row); res.inserted++; res.inserted_rows.push({ archive_code: row.archive_code, name: row.name, source: row.source });
        } else {
          const { uploaded_by_name, ...rest } = e; // الرافع ثابت بعد معرفته
          const next = { ...old, ...rest, status: e.status || "active" };
          if (JSON.stringify(next) === JSON.stringify(old)) res.unchanged++; else { index.set(k, next); res.updated++; }
        }
      }
      this?.calls && this.calls.upsert++;
      return res;
    },
    markMissing: async (run, sources) => {
      const s = seen.get(run) || new Set();
      const rows = [];
      for (const [k, r] of index) if (r.status === "active" && sources.includes(r.source) && !s.has(k)) { r.status = "deleted"; rows.push({ archive_code: r.archive_code, name: r.name }); }
      seen.delete(run);
      return { deleted: rows.length, rows };
    },
  };
}

// Drive وهمي: شجرة مجلدات مع صفحات
function fakeDrive(tree, { pageSize = 2, ready = true } = {}) {
  return {
    ready, rootName: "seem", projectMap: {}, projects: ["Homera", "ZL.Tours"],
    listPage: async (folderId, token) => {
      const kids = tree[folderId] || [];
      const off = Number(token || 0);
      const next = off + pageSize < kids.length ? String(off + pageSize) : "";
      return { files: kids.slice(off, off + pageSize), nextPageToken: next };
    },
  };
}

const run = async (r, db, drive) => { while (r.phase !== "done") await runSyncStep(r, { db, drive, budgetMs: 1e9 }); return r; };

const TREE = {
  root: [{ id: "H", name: "Homera", mimeType: FOLDER_MIME }, { id: "Z", name: "ZL Tours", mimeType: FOLDER_MIME }, { id: "r1", name: "loose.pdf", mimeType: "application/pdf" }],
  H: [{ id: "HD", name: "تصاميم", mimeType: FOLDER_MIME }, { id: "HT", name: "المهام", mimeType: FOLDER_MIME }],
  HD: [{ id: "d1", name: "logo.png", mimeType: "image/png", size: "10", md5Checksum: "m1", lastModifyingUser: { displayName: "Vulet", emailAddress: "v@x.com" } },
       { id: "d2", name: "cover.png", mimeType: "image/png", size: "20" },
       { id: "d3", name: "icon.svg", mimeType: "image/svg+xml", owners: [{ displayName: "Owner" }] }],
  HT: [{ id: "HTT", name: "تصميم الشعار", mimeType: FOLDER_MIME }],
  HTT: [{ id: "t1f", name: "draft.pdf", mimeType: "application/pdf" }],
  Z: [{ id: "z1", name: "contract.pdf", mimeType: "application/pdf" }],
};

test("الرافع لملف قديم من سجل الأنشطة (نفس الاسم وأقرب وقت خلال دقيقتين) وإلا «غير معروف»", () => {
  const f = { name: "عقد.pdf", created_at: "2026-11-01T10:00:00Z" };
  const acts = [
    { actor: "بعيد", label: "رفع عقد.pdf", created_at: "2026-11-01T10:05:00Z" },
    { actor: "لجين", label: "رفع عقد.pdf", created_at: "2026-11-01T10:01:30Z" },
    { actor: "أمل", label: "رفع عقد.pdf", created_at: "2026-11-01T09:59:40Z" },
    { actor: "اسم آخر", label: "ملف ثاني.pdf", created_at: "2026-11-01T10:00:00Z" },
  ];
  assert.deepEqual(inferUploader(f, acts), { name: "أمل", inferred: true });
  assert.deepEqual(inferUploader(f, [acts[0]]), { name: UNKNOWN_UPLOADER, inferred: false });
  assert.equal(inferUploader({ name: "x", created_at: "" }, acts).name, UNKNOWN_UPLOADER);
});

test("مزامنة كاملة: الملفات + مرفقات الشات + المحادثات + شجرة Drive بالصفحات والمجلدات الفرعية", async () => {
  const db = fakeDb({
    files: [
      { id: "f1", kind: "file", name: "a.pdf", path: "p/a.pdf", project: "Homera", category: "عقود", created_at: "2026-01-01T00:00:00Z", uploaded_by: "لجين" },
      { id: "f2", kind: "file", name: "old.doc", path: "p/old.doc", project: "", category: "أخرى", created_at: "2025-05-01T00:00:00Z" },
      { id: "f3", kind: "file", name: "t.png", path: "p/t.png", project: "Homera", category: "مرفق مهمة", task_id: "T1", created_at: "2026-02-01T00:00:00Z" },
    ],
    comments: [{ id: "c1", task_id: "T1", author: "أمل", attachments: [{ name: "x.png", path: "comments/T1/x.png" }] }, { id: "c2", task_id: "T1", author: "أمل", attachments: [] }],
    chat: [{ id: "m1", channel: "project:P1", author: "وجد", attachments: [{ name: "y.pdf", path: "chat/y.pdf" }] }],
    tasks: [{ id: "T1", task: "تصميم الشعار", project: "Homera" }],
    projects: [{ id: "P1", name: "ZL.Tours" }],
  });
  const r = await run(newRun({ by: "خالد" }), db, fakeDrive(TREE));
  const get = (s, ref) => db.index.get(`${s}|${ref}`);

  assert.equal(get("archive", "f1").uploaded_by_name, "لجين");
  assert.equal(get("archive", "f2").uploaded_by_name, UNKNOWN_UPLOADER);
  assert.equal(get("task_attachment", "f3").task_title, "تصميم الشعار");
  assert.equal(get("task_comment", "c1#0").project, "Homera");
  assert.equal(get("task_comment", "c1#0").uploaded_by_name, "أمل");
  assert.equal(get("chat", "m1#0").project, "ZL.Tours");
  // Drive: 6 ملفات عبر مجلدات فرعية وصفحات متعددة
  const drive = [...db.index.values()].filter((x) => x.source === "drive");
  assert.equal(drive.length, 6);
  assert.equal(get("drive", "d1").category, "تصاميم");
  assert.equal(get("drive", "d1").drive_path, "seem / Homera / تصاميم / logo.png");
  assert.equal(get("drive", "d1").uploaded_by_name, "Vulet");          // lastModifyingUser
  assert.equal(get("drive", "d3").uploaded_by_name, "Owner");          // owner
  assert.equal(get("drive", "d2").uploaded_by_name, UNKNOWN_UPLOADER); // لا بيانات = لا تخمين
  assert.equal(get("drive", "t1f").task_id, "T1");
  assert.equal(get("drive", "z1").project, "ZL.Tours");
  assert.equal(get("drive", "r1").project, "");
  assert.equal(r.stats.inserted, 11);
  assert.equal(r.drive_new.length, 6);

  // تشغيل ثانٍ بنفس البيانات: لا جديد ولا حذف
  const r2 = await run(newRun({ by: "خالد" }), db, fakeDrive(TREE));
  assert.equal(r2.stats.inserted, 0);
  assert.equal(r2.stats.updated, 0);
  assert.equal(r2.stats.unchanged, 11);
  assert.equal(r2.stats.deleted, 0);
});

test("ملف اختفى من Drive أو من جدول الملفات يصير «محذوف»", async () => {
  const files = [{ id: "f1", kind: "file", name: "a.pdf", path: "a" }, { id: "f2", kind: "file", name: "b.pdf", path: "b" }];
  const db = fakeDb({ files });
  await run(newRun(), db, fakeDrive(TREE));
  files.pop(); // حُذف f2 من الجدول خارج النظام
  const tree2 = { ...TREE, HD: TREE.HD.slice(1) }; // حُذف logo.png من Drive
  const r = await run(newRun(), db, fakeDrive(tree2));
  assert.equal(r.stats.deleted, 2);
  assert.equal(db.index.get("archive|f2").status, "deleted");
  assert.equal(db.index.get("drive|d1").status, "deleted");
  assert.equal(db.index.get("drive|d2").status, "active");
});

test("لا نعلّم «محذوف» لمصدر لم يكتمل مسحه (Drive غير مربوط، أو أخطاء، أو جدول المحادثات غير موجود)", async () => {
  const db = fakeDb({ chat: [{ id: "m1", channel: "general", attachments: [{ name: "y.pdf", path: "y" }] }] });
  await run(newRun(), db, fakeDrive(TREE));
  // Drive غير مربوط + المحادثات غير موجودة
  const db2 = Object.assign(db, { listChat: async () => { throw Object.assign(new Error("x"), { missingTable: true }); } });
  const r = await run(newRun(), db2, { ready: false, reason: "Google Drive غير مربوط" });
  assert.equal(r.drive_skipped, "Google Drive غير مربوط");
  assert.equal(r.chat_skipped, "جدول المحادثات غير موجود");
  assert.equal(r.stats.deleted, 0);
  assert.equal(db.index.get("drive|d1").status, "active");
  assert.equal(db.index.get("chat|m1#0").status, "active");
  assert.match(summaryLabel(summarize(r)), /تخطّي Drive: Google Drive غير مربوط/);

  // أخطاء في مرحلة Drive: لا حذف لملفات Drive
  const db3 = fakeDb({ failRefs: ["d2"] });
  await run(newRun(), db3, fakeDrive(TREE));
  const r3 = await run(newRun(), Object.assign(db3, {}), fakeDrive({ ...TREE, HD: [TREE.HD[1]] }));
  assert.ok(r3.stats.errors > 0);
  assert.equal(r3.stats.deleted, 0);
  assert.equal(db3.index.get("drive|d1").status, "active");
});

test("الدفعات تُستأنف من آخر نقطة عند انتهاء المهلة (cursor محفوظ)", async () => {
  const files = Array.from({ length: BATCH * 2 + 5 }, (_, i) => ({ id: `f${i}`, kind: "file", name: `${i}.pdf`, path: `${i}` }));
  const db = fakeDb({ files });
  const r = newRun();
  // ساعة تتقدّم بمقدار المهلة كاملة عند كل استدعاء: دفعة واحدة لكل طلب
  let t = 0;
  const clock = () => (t += 10);
  const steps = [];
  while (r.phase !== "done") {
    await runSyncStep(r, { db, drive: fakeDrive(TREE), budgetMs: 15, clock });
    steps.push(`${r.phase}:${r.cursor.offset ?? "q"}`);
    // محاكاة حفظ واسترجاع الحالة بين الطلبات (JSON في app_settings)
    Object.assign(r, JSON.parse(JSON.stringify(r)));
  }
  assert.ok(steps.length > 3, steps.join(","));
  assert.equal(steps[0], `files:${BATCH}`);
  assert.equal(steps[1], `files:${BATCH * 2}`);
  assert.equal([...db.index.values()].filter((x) => x.source === "archive").length, files.length);
  assert.equal(r.stats.inserted, files.length + 6);
});

test("مجلد «الأرشيف» (النسخ الشهرية الإدارية) لا يدخل الفهرس", async () => {
  const tree = { root: [{ id: "A", name: "الأرشيف", mimeType: FOLDER_MIME }, { id: "x1", name: "a.pdf", mimeType: "application/pdf" }],
    A: [{ id: "M", name: "فهارس شهرية", mimeType: FOLDER_MIME }], M: [{ id: "xl", name: "فهرس-أرشيف-GCC-2026-11.xlsx", mimeType: "x" }] };
  const db = fakeDb();
  await run(newRun(), db, fakeDrive(tree));
  assert.deepEqual([...db.index.keys()], ["drive|x1"]);
});
