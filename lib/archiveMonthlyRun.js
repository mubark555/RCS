// تنفيذ النسخة الشهرية لفهرس الأرشيف على الخادم (يستدعيه الكرون app/api/cron/archive-monthly):
//   مزامنة الفهرس ← توليد Excel الشهر السابق (نسخة إدارية كاملة) ← رفعه إلى Drive:
//   <الجذر>/الأرشيف/فهارس شهرية/فهرس-أرشيف-GCC-YYYY-MM.xlsx
// آمن للتكرار: إن وُجد الملف في Drive لا يُكرَّر.

import ExcelJS from "exceljs";
import { loadDriveCfg, driveReady, ensurePath, findInFolder, uploadBuffer } from "@/lib/googleDrive.mjs";
import { syncStep, readState as readSyncState } from "@/lib/archiveSyncDb";
import { buildExportModel, writeWorkbook } from "@/lib/archiveExport.mjs";
import { decide, monthRows, pastGrace, MONTHLY_FOLDER, STATE_KEY } from "@/lib/archiveMonthly.mjs";
import { annotateRows } from "@/lib/archiveView.mjs";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const MONTHLY_BY = "النسخة الشهرية التلقائية";

async function getSetting(svc, key) {
  const { data } = await svc.from("app_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}
async function setState(svc, value) {
  await svc.from("app_settings").upsert({ key: STATE_KEY, value, updated_at: new Date().toISOString() });
}

async function allIndexRows(svc) {
  const out = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await svc.from("file_index").select("*").order("uploaded_at", { ascending: true }).range(off, off + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

/**
 * @returns {Promise<{status:number, body:object}>}
 */
export async function runMonthly(svc, { now = new Date(), month, budgetMs = 30000 } = {}) {
  const state = (await getSetting(svc, STATE_KEY)) || {};
  const d = decide(now, state, { month });
  if (!d.run) return { status: 200, body: { ok: true, skipped: true, reason: d.reason } };
  const target = d.target;
  const save = (patch) => setState(svc, { ...state, ...patch, updated_at: new Date().toISOString() });

  // Google Drive
  const stored = await getSetting(svc, "drive_oauth");
  const cfg = loadDriveCfg(stored);
  if (!driveReady(cfg)) {
    const msg = "Google Drive غير مربوط — اربطه من صفحة Google Drive حتى تُحفظ النسخة الشهرية.";
    await save({ pending_month: target.key, last_error: msg });
    return { status: 503, body: { ok: false, error: msg } };
  }
  const folder = await ensurePath(cfg, "root", MONTHLY_FOLDER);
  const existing = await findInFolder(cfg, folder, target.fileName);
  if (existing) {
    await save({ done_month: target.key, pending_month: null, last_error: "",
      file: state.file?.id === existing.id ? state.file : { id: existing.id, name: existing.name, link: existing.webViewLink || "", at: existing.createdTime || "" } });
    return { status: 200, body: { ok: true, skipped: true, reason: `الملف ${target.fileName} موجود مسبقاً في Drive.` } };
  }

  // 1) المزامنة (على دفعات — إن لم تكتمل نكمل غداً، إلا بعد مهلة الأيام)
  let syncNote = "";
  try {
    const r = await syncStep(svc, { by: MONTHLY_BY, budgetMs });
    if (r.busy || !r.done) {
      if (!pastGrace(now) && !month) {
        await save({ pending_month: target.key, last_error: "" });
        return { status: 202, body: { ok: true, pending: true, reason: r.busy ? "مزامنة شغّالة من جلسة ثانية — نكمل غداً." : "المزامنة لم تكتمل — نكمل غداً." } };
      }
      syncNote = "تنبيه: المزامنة لم تكتمل قبل توليد هذه النسخة، فقد تنقص ملفات Drive الأحدث.";
    }
  } catch (e) {
    if (!pastGrace(now) && !month) {
      await save({ pending_month: target.key, last_error: `تعذّرت المزامنة: ${e?.message || e}` });
      return { status: 202, body: { ok: true, pending: true, reason: `تعذّرت المزامنة (${e?.message || e}) — نعيد المحاولة غداً.` } };
    }
    syncNote = `تنبيه: تعذّرت المزامنة قبل توليد هذه النسخة (${e?.message || e}).`;
  }

  // 2) Excel الشهر السابق — نسخة إدارية كاملة (كل الملفات بما فيها المالية)
  const [rows, codes, notify, projects, syncState] = await Promise.all([
    allIndexRows(svc), getSetting(svc, "archive_codes"), getSetting(svc, "notify"),
    svc.from("projects").select("name").then((r) => r.data || []), readSyncState(svc),
  ]);
  const monthly = monthRows(annotateRows(rows), target); // الاسم الواضح (والمرافقة تأخذ اسم ملفها الأساسي)
  const origin = String(notify?.systemUrl || process.env.APP_URL || "").trim();
  const model = buildExportModel(monthly, {
    title: `فهرس أرشيف GCC — شهر ${target.key} (نسخة إدارية كاملة)`,
    filters: { from: target.fromDate, to: target.toDate, status: "all" },
    exportedBy: MONTHLY_BY,
    now,
    origin,
    projectNames: projects.map((p) => p.name),
    codeOverrides: codes?.projects || {},
    lastSync: syncState?.last || null,
  });
  if (syncNote) model.filters.push(["ملاحظة", syncNote]);
  model.filters.push(["النطاق", "الملفات المرفوعة أو المحذوفة خلال الشهر"]);
  const buffer = Buffer.from(await writeWorkbook(ExcelJS, model).xlsx.writeBuffer());

  // 3) الرفع إلى Drive (نتحقق مرة ثانية قبل الرفع لتفادي التكرار عند تشغيلين متقاربين)
  if (await findInFolder(cfg, folder, target.fileName)) {
    await save({ done_month: target.key, pending_month: null, last_error: "" });
    return { status: 200, body: { ok: true, skipped: true, reason: "رُفع الملف من تشغيل آخر." } };
  }
  const up = await uploadBuffer(cfg, { parent: folder, name: target.fileName, mime: XLSX_MIME, buffer });
  const file = { id: up.id, name: up.name, link: up.webViewLink || "", rows: monthly.length, at: new Date().toISOString(), month: target.key, note: syncNote };
  await save({ done_month: target.key, pending_month: null, last_error: "", file, history: [file, ...(state.history || [])].slice(0, 24) });
  await svc.from("activity").insert([{ actor: MONTHLY_BY, action: "create", entity: "فهرس الأرشيف",
    label: `النسخة الشهرية ${target.key}: ${target.fileName} (${monthly.length} ملف)` }]);
  return { status: 200, body: { ok: true, month: target.key, file: up.name, rows: monthly.length, note: syncNote || undefined } };
}
