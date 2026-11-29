// مزامنة فهرس الأرشيف واسترجاع الملفات القديمة (محرك نقي: قاعدة البيانات و Drive تُمرَّر كمحوّلات).
//
// المرحلة db: دالة قاعدة البيانات file_index_backfill() تمر على كل مصادر النظام (الملفات، مرفقات المهام
//   والمحادثات، روابط الاجتماعات والمهام، الفواتير…) وتعمل upsert آمن للتكرار وتعلّم «محذوف» ما اختفى من مصدره.
//   تعمل بجلسة المدير نفسه (security definer) — لا تحتاج مفتاح الخدمة.
// المرحلة drive: شجرة Google Drive كاملة على دفعات مع cursor محفوظ (يتحمّل حد مهلة Vercel ويُستأنف).
// المرحلة finish: كشف ملفات Drive المحذوفة — بمفتاح الخدمة فقط (يحتاج تتبّع ما شوهد في التشغيل).

import { driveEntry, ARCHIVE_FOLDER } from "./driveIndex.mjs";
import { UNKNOWN_UPLOADER } from "./archiveIndex.mjs";

export const FOLDER_MIME = "application/vnd.google-apps.folder";

// رسائل نقص مفتاح الخدمة (تظهر للمستخدم بدل الفشل الصامت)
const HOW = "أضفه في Vercel ← مشروع vulet ← Settings ← Environment Variables باسم SUPABASE_SERVICE_ROLE_KEY (قيمته من Supabase ← Project Settings ← API ← service_role)، ثم أعد النشر (Redeploy).";
export const SERVICE_KEY_MISSING = {
  sync: `المزامنة متوقفة: مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW}`,
  driveGone: "كشف ملفات Drive المحذوفة يحتاج مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY — تُكشف تلقائياً عند الحذف من داخل النظام.",
  drive: `رُفع الملف إلى Google Drive، لكن لم يُسجَّل في فهرس الأرشيف لأن مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW} بعدها اضغط «مزامنة الفهرس» من «تخصيص النظام» لتسجيل الملفات الفائتة.`,
  driveTrash: `نُقل الملف لسلة Google Drive، لكن لم يُحدَّث فهرس الأرشيف لأن مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW}`,
};

export const PHASES = ["db", "drive", "finish"];
export const PHASE_LABELS = {
  db: "ملفات النظام: المهام، المشاريع، المحادثات، الاجتماعات، الفواتير، الروابط",
  drive: "Google Drive",
  finish: "تعليم ملفات Drive المحذوفة",
};

export const BATCH = 200;
const KEEP_NEW = 500;   // حد قائمة ملفات Drive الجديدة المحفوظة في الملخص
const KEEP_ERRORS = 50;
const WINDOW_MS = 2 * 60 * 1000;

export const SYNC_BY = "مزامنة الفهرس";

/**
 * الرافع لملف قديم: نشاط في السجل يحمل اسم الملف ضمن دقيقتين من وقت الرفع (الأقرب).
 * إن لم يوجد: «غير معروف — قبل تفعيل الفهرسة» (بلا تخمين).
 */
export function inferUploader(file, activities = []) {
  const name = String(file?.name || "").trim();
  const at = Date.parse(file?.created_at || file?.uploaded_at || "");
  if (!name || Number.isNaN(at)) return { name: UNKNOWN_UPLOADER, inferred: false };
  let best = null;
  for (const a of activities || []) {
    const t = Date.parse(a.created_at || "");
    if (Number.isNaN(t) || !a.actor) continue;
    const d = Math.abs(t - at);
    if (d > WINDOW_MS) continue;
    if (!String(a.label || "").includes(name)) continue;
    if (!best || d < best.d) best = { actor: a.actor, d };
  }
  return best ? { name: best.actor, inferred: true } : { name: UNKNOWN_UPLOADER, inferred: false };
}

export function newRun({ by = "", now = new Date().toISOString(), id } = {}) {
  return {
    id: id || `sync_${Date.parse(now).toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    by,
    started_at: now,
    phase: "db",
    cursor: { offset: 0 },
    stats: { inserted: 0, updated: 0, unchanged: 0, deleted: 0, errors: 0, scanned: 0 },
    by_source: {},
    drive_gone_skipped: "",
    phase_errors: {},
    errors: [],
    drive_new: [],
    drive_skipped: "",
    deleted_rows: [],
  };
}

function addResult(run, phase, res) {
  run.stats.inserted += res.inserted || 0;
  run.stats.updated += res.updated || 0;
  run.stats.unchanged += res.unchanged || 0;
  const errs = res.errors || [];
  run.stats.errors += errs.length;
  if (errs.length) run.phase_errors[phase] = (run.phase_errors[phase] || 0) + errs.length;
  run.errors = [...run.errors, ...errs].slice(0, KEEP_ERRORS);
  if (phase === "drive") {
    run.drive_new = [...run.drive_new, ...(res.inserted_rows || [])].slice(0, KEEP_NEW);
  }
}

const withUploader = (e, name) => (e.uploaded_by_name ? e : { ...e, uploaded_by_name: name || UNKNOWN_UPLOADER });

// كل مصادر قاعدة البيانات دفعة واحدة داخل Postgres (file_index_backfill)
async function stepDb(run, db) {
  const res = (await db.backfill()) || {};
  run.stats.inserted += res.inserted || 0;
  run.stats.deleted += res.deleted || 0;
  // ملفات Drive تُعدّ في مرحلة drive (مسح الشجرة كاملة) — لا نكررها هنا
  const { drive: _drive, ...by } = res.indexed && typeof res.indexed === "object" ? res.indexed : {};
  for (const [k, n] of Object.entries(by)) run.by_source[k] = (run.by_source[k] || 0) + (Number(n) || 0);
  const total = Object.values(by).reduce((a, n) => a + (Number(n) || 0), 0);
  run.stats.scanned += total;
  run.stats.unchanged += Math.max(0, total - (res.inserted || 0));
  run.total_active = res.total_active ?? null;
  return next(run);
}

async function stepDrive(run, db, drive) {
  if (!drive?.ready) {
    run.drive_skipped = drive?.reason || "Google Drive غير مربوط";
    return next(run);
  }
  if (!run.cursor.queue) run.cursor = { queue: [{ id: "root", trail: [] }], pageToken: "" };
  const { queue } = run.cursor;
  if (!queue.length) return next(run);
  const head = queue[0];
  const page = await drive.listPage(head.id, run.cursor.pageToken || "");
  const files = [];
  for (const f of page.files) {
    if (f.mimeType === FOLDER_MIME) {
      // <الجذر>/الأرشيف (النسخ الشهرية الإدارية) لا يدخل الفهرس — يراه أصحاب المالية والتخصيص فقط من Drive
      if (!head.trail.length && f.name === ARCHIVE_FOLDER) continue;
      queue.push({ id: f.id, trail: [...head.trail, { id: f.id, name: f.name }] });
    }
    else files.push(f);
  }
  if (files.length) {
    let entries = files.map((f) => withUploader(driveEntry(f, { trail: head.trail, rootName: drive.rootName, projectMap: drive.projectMap, projects: drive.projects })));
    const titles = [...new Set(entries.map((e) => e.task_title).filter(Boolean))];
    if (titles.length) {
      const tasks = await db.tasksByTitles(titles);
      entries = entries.map((e) => {
        if (!e.task_title) return e;
        const t = tasks.find((x) => x.task === e.task_title && (!e.project || x.project === e.project)) || tasks.find((x) => x.task === e.task_title);
        return t ? { ...e, task_id: String(t.id) } : e;
      });
    }
    addResult(run, "drive", await db.upsertMany(entries, db.tracksRuns ? run.id : null));
    run.stats.scanned += entries.length;
    run.by_source.drive = (run.by_source.drive || 0) + entries.length;
  }
  if (page.nextPageToken) run.cursor.pageToken = page.nextPageToken;
  else { queue.shift(); run.cursor.pageToken = ""; }
  if (!queue.length) return next(run);
}

async function stepFinish(run, db) {
  // كشف حذف ملفات Drive يحتاج تتبّع ما شوهد في هذا التشغيل (مفتاح الخدمة)، ولا نعلّم «محذوف»
  // إلا إذا اكتمل مسح Drive بلا أخطاء (حتى لا يُحذف ملف لم نتمكن من قراءته)
  if (!db.tracksRuns) run.drive_gone_skipped = run.drive_skipped ? "" : SERVICE_KEY_MISSING.driveGone;
  else if (!run.phase_errors.drive && !run.drive_skipped) {
    const res = await db.markMissing(run.id, ["drive"]);
    run.stats.deleted += res.deleted || 0;
    run.deleted_rows = (res.rows || []).slice(0, KEEP_ERRORS);
  }
  run.phase = "done";
}

function next(run) {
  run.phase = PHASES[PHASES.indexOf(run.phase) + 1] || "done";
  run.cursor = { offset: 0 };
}

/**
 * يعالج دفعات حتى انتهاء الوقت المتاح أو اكتمال المزامنة.
 * @returns {Promise<object>} run المحدَّث (phase === "done" عند الاكتمال)
 */
export async function runSyncStep(run, { db, drive, budgetMs = 20000, clock = Date.now, onProgress } = {}) {
  const start = clock();
  while (run.phase !== "done" && clock() - start < budgetMs) {
    if (run.phase === "db") await stepDb(run, db);
    else if (run.phase === "drive") await stepDrive(run, db, drive);
    else if (run.phase === "finish") await stepFinish(run, db);
    else run.phase = "done";
    if (onProgress) await onProgress(run);
  }
  return run;
}

// ملخص التشغيل المنتهي (يُحفظ في app_settings.archive_sync.last ويُعرض في الواجهة)
export function summarize(run, now = new Date().toISOString()) {
  return {
    run_id: run.id,
    by: run.by,
    started_at: run.started_at,
    finished_at: now,
    inserted: run.stats.inserted,
    updated: run.stats.updated,
    unchanged: run.stats.unchanged,
    deleted: run.stats.deleted,
    errors: run.stats.errors,
    scanned: run.stats.scanned,
    error_samples: run.errors,
    drive_new: run.drive_new,
    deleted_rows: run.deleted_rows,
    drive_skipped: run.drive_skipped,
    drive_gone_skipped: run.drive_gone_skipped || "",
    by_source: run.by_source || {},
    total_active: run.total_active ?? null,
  };
}

export const summaryLabel = (s) =>
  `مزامنة الفهرس: ${s.inserted} جديد، ${s.updated} محدّث، ${s.deleted} محذوف، ${s.errors} أخطاء${s.drive_skipped ? ` (تخطّي Drive: ${s.drive_skipped})` : ""}`;
