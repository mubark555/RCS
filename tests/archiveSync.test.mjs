import { test } from "node:test";
import assert from "node:assert/strict";
import { runSyncStep, newRun, inferUploader, summarize, summaryLabel, FOLDER_MIME } from "../lib/archiveSync.mjs";
import { UNKNOWN_UPLOADER } from "../lib/archiveIndex.mjs";

// قاعدة بيانات وهمية تحاكي file_index_backfill / file_index_upsert_many / file_index_mark_missing
// tracksRuns=false = جلسة المدير بدون مفتاح الخدمة (لا تتبّع لما شوهد → لا كشف حذف Drive)
function fakeDb({ tasks = [], failRefs = [], backfill = null, tracksRuns = true } = {}) {
  const index = new Map(); // `${source}|${ref}` → row
  const seen = new Map();  // run → Set
  const runs = [];         // قيم p_run المرسلة
  let seq = 0;
  return {
    index, runs, tracksRuns,
    backfill: async () => backfill || { indexed: {}, inserted: 0, deleted: 0, total_active: index.size },
    tasksByTitles: async (ts) => tasks.filter((t) => ts.includes(t.task)),
    upsertMany: async (entries, run) => {
      runs.push(run);
      const res = { inserted: 0, updated: 0, unchanged: 0, errors: [], inserted_rows: [] };
      const s = seen.get(run) || new Set(); if (run) seen.set(run, s);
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

const BACKFILL = { indexed: { archive: 5, chat: 2, finance: 1, link: 1, meeting: 2, project_file: 1, task_attachment: 1, task_comment: 2, task_link: 2 }, inserted: 17, deleted: 1, total_active: 17 };

test("مزامنة كاملة: مصادر قاعدة البيانات (file_index_backfill) + شجرة Drive بالصفحات والمجلدات الفرعية", async () => {
  const db = fakeDb({ tasks: [{ id: "T1", task: "تصميم الشعار", project: "Homera" }], backfill: BACKFILL });
  const r = await run(newRun({ by: "خالد" }), db, fakeDrive(TREE));
  const get = (s, ref) => db.index.get(`${s}|${ref}`);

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
  // المجموع: 17 من قاعدة البيانات + 6 من Drive
  assert.equal(r.stats.inserted, 23);
  assert.equal(r.stats.deleted, 1);
  assert.equal(r.drive_new.length, 6);
  const sum = summarize(r);
  assert.deepEqual(sum.by_source, { ...BACKFILL.indexed, drive: 6 });
  assert.equal(sum.total_active, 17);
  assert.match(summaryLabel(sum), /^مزامنة الفهرس: 23 جديد، 0 محدّث، 1 محذوف، 0 أخطاء$/);

  // تشغيل ثانٍ: لا جديد في Drive
  const db2 = Object.assign(db, { backfill: async () => ({ indexed: BACKFILL.indexed, inserted: 0, deleted: 0, total_active: 23 }) });
  const r2 = await run(newRun({ by: "خالد" }), db2, fakeDrive(TREE));
  assert.equal(r2.stats.inserted, 0);
  assert.equal(r2.stats.updated, 0);
  assert.equal(r2.stats.unchanged, 17 + 6);
  assert.equal(r2.stats.deleted, 0);
});

test("ملف اختفى من Drive يصير «محذوف» (بمفتاح الخدمة)", async () => {
  const db = fakeDb();
  await run(newRun(), db, fakeDrive(TREE));
  const tree2 = { ...TREE, HD: TREE.HD.slice(1) }; // حُذف logo.png من Drive
  const r = await run(newRun(), db, fakeDrive(tree2));
  assert.equal(r.stats.deleted, 1);
  assert.equal(db.index.get("drive|d1").status, "deleted");
  assert.equal(db.index.get("drive|d2").status, "active");
});

test("بدون مفتاح الخدمة: المزامنة تعمل بجلسة المدير، بلا p_run، ولا تكشف حذف Drive (مع رسالة واضحة)", async () => {
  const db = fakeDb({ tracksRuns: false, backfill: BACKFILL });
  await run(newRun(), db, fakeDrive(TREE));
  const r = await run(newRun(), db, fakeDrive({ ...TREE, HD: TREE.HD.slice(1) }));
  assert.ok(db.runs.every((x) => x === null), "لا يُرسل p_run بجلسة المستخدم");
  assert.equal(db.index.get("drive|d1").status, "active");
  assert.equal(r.stats.deleted, 1); // من قاعدة البيانات فقط
  assert.match(summarize(r).drive_gone_skipped, /SUPABASE_SERVICE_ROLE_KEY/);
});

test("لا نعلّم «محذوف» في Drive إذا لم يكتمل مسحه (غير مربوط أو أخطاء)", async () => {
  const db = fakeDb();
  await run(newRun(), db, fakeDrive(TREE));
  const r = await run(newRun(), db, { ready: false, reason: "Google Drive غير مربوط" });
  assert.equal(r.drive_skipped, "Google Drive غير مربوط");
  assert.equal(r.stats.deleted, 0);
  assert.equal(db.index.get("drive|d1").status, "active");
  assert.match(summaryLabel(summarize(r)), /تخطّي Drive: Google Drive غير مربوط/);

  const db3 = fakeDb({ failRefs: ["d2"] });
  await run(newRun(), db3, fakeDrive(TREE));
  const r3 = await run(newRun(), db3, fakeDrive({ ...TREE, HD: [TREE.HD[1]] }));
  assert.ok(r3.stats.errors > 0);
  assert.equal(r3.stats.deleted, 0);
  assert.equal(db3.index.get("drive|d1").status, "active");
});

test("الدفعات تُستأنف من آخر نقطة عند انتهاء المهلة (cursor محفوظ)", async () => {
  const many = Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, name: `${i}.pdf`, mimeType: "application/pdf" }));
  const db = fakeDb({ backfill: BACKFILL });
  const r = newRun();
  let t = 0;
  const clock = () => (t += 10); // دفعة واحدة لكل طلب
  const steps = [];
  while (r.phase !== "done") {
    await runSyncStep(r, { db, drive: fakeDrive({ root: many }, { pageSize: 2 }), budgetMs: 15, clock });
    steps.push(r.phase);
    Object.assign(r, JSON.parse(JSON.stringify(r))); // حفظ واسترجاع الحالة (JSON في app_settings)
  }
  assert.equal(steps[0], "drive");
  assert.ok(steps.filter((x) => x === "drive").length >= 3, steps.join(","));
  assert.equal([...db.index.values()].filter((x) => x.source === "drive").length, 7);
  assert.equal(r.stats.inserted, 17 + 7);
});

test("مجلد «الأرشيف» (النسخ الشهرية الإدارية) لا يدخل الفهرس", async () => {
  const tree = { root: [{ id: "A", name: "الأرشيف", mimeType: FOLDER_MIME }, { id: "x1", name: "a.pdf", mimeType: "application/pdf" }],
    A: [{ id: "M", name: "فهارس شهرية", mimeType: FOLDER_MIME }], M: [{ id: "xl", name: "فهرس-أرشيف-GCC-2026-11.xlsx", mimeType: "x" }] };
  const db = fakeDb();
  await run(newRun(), db, fakeDrive(tree));
  assert.deepEqual([...db.index.keys()], ["drive|x1"]);
});
