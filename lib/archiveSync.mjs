// مزامنة فهرس الأرشيف واسترجاع الملفات القديمة (محرك نقي: قاعدة البيانات و Drive تُمرَّر كمحوّلات).
//
// يمر على: صفوف files ← مرفقات شات المهام ← مرفقات المحادثات ← شجرة Google Drive كاملة،
// ويعمل upsert لكل ملف (آمن للتكرار)، ثم يعلّم «محذوف» كل صف فعّال لم يعد في مصدره.
// يعمل على دفعات مع cursor محفوظ، فيتحمّل حد مهلة Vercel ويُستأنف من آخر نقطة.

import { entryFromFileRow, entriesFromMessage } from "./fileIndexEntries.mjs";
import { driveEntry, ARCHIVE_FOLDER } from "./driveIndex.mjs";
import { UNKNOWN_UPLOADER } from "./archiveIndex.mjs";

export const FOLDER_MIME = "application/vnd.google-apps.folder";

// رسائل نقص مفتاح الخدمة (تظهر للمستخدم بدل الفشل الصامت)
const HOW = "أضفه في Vercel ← مشروع vulet ← Settings ← Environment Variables باسم SUPABASE_SERVICE_ROLE_KEY (قيمته من Supabase ← Project Settings ← API ← service_role)، ثم أعد النشر (Redeploy).";
export const SERVICE_KEY_MISSING = {
  sync: `المزامنة متوقفة: مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW}`,
  drive: `رُفع الملف إلى Google Drive، لكن لم يُسجَّل في فهرس الأرشيف لأن مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW} بعدها اضغط «مزامنة الفهرس» من «تخصيص النظام» لتسجيل الملفات الفائتة.`,
  driveTrash: `نُقل الملف لسلة Google Drive، لكن لم يُحدَّث فهرس الأرشيف لأن مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW}`,
};

export const PHASES = ["files", "comments", "chat", "drive", "finish"];
export const PHASE_LABELS = {
  files: "ملفات الأرشيف والمهام والمالية والمشاريع",
  comments: "مرفقات شات المهام",
  chat: "مرفقات المحادثات",
  drive: "Google Drive",
  finish: "تعليم الملفات المحذوفة من مصدرها",
};

// المصادر التي يُكشف حذفها في كل مرحلة
const PHASE_SOURCES = {
  files: ["archive", "task_attachment", "finance", "project_file", "link"],
  comments: ["task_comment"],
  chat: ["chat"],
  drive: ["drive"],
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
    phase: "files",
    cursor: { offset: 0 },
    stats: { inserted: 0, updated: 0, unchanged: 0, deleted: 0, errors: 0, scanned: 0 },
    phase_errors: {},
    errors: [],
    drive_new: [],
    drive_skipped: "",
    chat_skipped: "",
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

async function stepFiles(run, db) {
  const rows = await db.listFiles(run.cursor.offset || 0, BATCH);
  if (rows.length) {
    const times = rows.map((r) => Date.parse(r.created_at || "")).filter((t) => !Number.isNaN(t));
    const acts = times.length
      ? await db.activitiesBetween(new Date(Math.min(...times) - WINDOW_MS).toISOString(), new Date(Math.max(...times) + WINDOW_MS).toISOString())
      : [];
    const taskIds = [...new Set(rows.map((r) => r.task_id).filter(Boolean))];
    const tasks = taskIds.length ? await db.tasksByIds(taskIds) : [];
    const title = Object.fromEntries(tasks.map((t) => [String(t.id), t.task || ""]));
    const entries = rows.map((r) => {
      const e = entryFromFileRow(r, { taskTitle: title[String(r.task_id)] || "" });
      return r.uploaded_by ? e : withUploader(e, inferUploader(r, acts).name);
    });
    addResult(run, "files", await db.upsertMany(entries, run.id));
    run.stats.scanned += rows.length;
  }
  if (rows.length < BATCH) return next(run);
  run.cursor = { offset: (run.cursor.offset || 0) + rows.length };
}

async function stepMessages(run, db, kind) {
  const source = kind === "comments" ? "task_comment" : "chat";
  let rows;
  try {
    rows = kind === "comments" ? await db.listComments(run.cursor.offset || 0, BATCH) : await db.listChat(run.cursor.offset || 0, BATCH);
  } catch (e) {
    if (kind === "chat" && e?.missingTable) { run.chat_skipped = "جدول المحادثات غير موجود"; return next(run); }
    throw e;
  }
  const withFiles = rows.filter((m) => Array.isArray(m.attachments) && m.attachments.length);
  if (withFiles.length) {
    let ctxOf;
    if (kind === "comments") {
      const tasks = await db.tasksByIds([...new Set(withFiles.map((m) => m.task_id).filter(Boolean))]);
      const byId = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
      ctxOf = (m) => ({ project: byId[String(m.task_id)]?.project || "", task_id: String(m.task_id || ""), task_title: byId[String(m.task_id)]?.task || "", channelLabel: "شات المهمة" });
    } else {
      const pids = [...new Set(withFiles.map((m) => String(m.channel || "")).filter((c) => c.startsWith("project:")).map((c) => c.slice(8)))];
      const projects = pids.length ? await db.projectsByIds(pids) : [];
      const pname = Object.fromEntries(projects.map((p) => [String(p.id), p.name]));
      ctxOf = (m) => {
        const c = String(m.channel || "");
        if (c.startsWith("project:")) { const n = pname[c.slice(8)] || ""; return { project: n, channelLabel: `محادثة المشروع${n ? `: ${n}` : ""}` }; }
        return { project: "", channelLabel: c === "general" ? "المحادثة العامة" : c };
      };
    }
    const entries = withFiles.flatMap((m) => entriesFromMessage(source, m, ctxOf(m)).map((e) => withUploader(e, m.author)));
    addResult(run, kind, await db.upsertMany(entries, run.id));
    run.stats.scanned += entries.length;
  }
  if (rows.length < BATCH) return next(run);
  run.cursor = { offset: (run.cursor.offset || 0) + rows.length };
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
    addResult(run, "drive", await db.upsertMany(entries, run.id));
    run.stats.scanned += entries.length;
  }
  if (page.nextPageToken) run.cursor.pageToken = page.nextPageToken;
  else { queue.shift(); run.cursor.pageToken = ""; }
  if (!queue.length) return next(run);
}

async function stepFinish(run, db) {
  // لا نعلّم «محذوف» إلا للمصادر التي اكتمل مسحها بلا أخطاء (حتى لا يُحذف ملف لم نتمكن من قراءته)
  const sources = [];
  if (!run.phase_errors.files) sources.push(...PHASE_SOURCES.files);
  if (!run.phase_errors.comments) sources.push(...PHASE_SOURCES.comments);
  if (!run.phase_errors.chat && !run.chat_skipped) sources.push(...PHASE_SOURCES.chat);
  if (!run.phase_errors.drive && !run.drive_skipped) sources.push(...PHASE_SOURCES.drive);
  const res = await db.markMissing(run.id, sources);
  run.stats.deleted += res.deleted || 0;
  run.deleted_rows = (res.rows || []).slice(0, KEEP_ERRORS);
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
    if (run.phase === "files") await stepFiles(run, db);
    else if (run.phase === "comments") await stepMessages(run, db, "comments");
    else if (run.phase === "chat") await stepMessages(run, db, "chat");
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
    chat_skipped: run.chat_skipped,
  };
}

export const summaryLabel = (s) =>
  `مزامنة الفهرس: ${s.inserted} جديد، ${s.updated} محدّث، ${s.deleted} محذوف، ${s.errors} أخطاء${s.drive_skipped ? ` (تخطّي Drive: ${s.drive_skipped})` : ""}`;
