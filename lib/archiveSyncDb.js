// محوّلات محرك المزامنة (lib/archiveSync.mjs) لقاعدة Supabase و Google Drive — للخادم فقط.
// تُستخدم من مسار المزامنة اليدوي (بمفتاح الخدمة أو بجلسة المدير)، ومن الكرون الشهري.

import { loadDriveCfg, driveReady, listIndexPage } from "@/lib/googleDrive.mjs";
import { runSyncStep, newRun, summarize, summaryLabel, SYNC_BY } from "@/lib/archiveSync.mjs";

export const STATE_KEY = "archive_sync"; // { run: {…قيد التشغيل}, last: {…آخر ملخص}, lease_until }

const ok = ({ data, error }) => { if (error) throw error; return data || []; };

// service=true: عميل مفتاح الخدمة (يتتبّع ما شوهد في التشغيل فيكشف ملفات Drive المحذوفة).
// service=false: جلسة المدير نفسه — دوال قاعدة البيانات security definer تتحقق من صلاحيته.
export function dbAdapter(client, { service = true } = {}) {
  return {
    tracksRuns: service,
    backfill: async () => {
      const { data, error } = await client.rpc("file_index_backfill");
      if (error) throw error;
      return data || {};
    },
    tasksByTitles: async (titles) => (titles.length ? ok(await client.from("tasks").select("id,task,project").in("task", titles)) : []),
    upsertMany: async (entries, run) => {
      const { data, error } = await client.rpc("file_index_upsert_many", run ? { p: entries, p_run: run } : { p: entries });
      if (error) throw error;
      return data || {};
    },
    markMissing: async (run, sources) => {
      if (!service) return { deleted: 0, rows: [] };
      const { data, error } = await client.rpc("file_index_mark_missing", { p_run: run, p_sources: sources, p_by: SYNC_BY });
      if (error) throw error;
      return data || {};
    },
  };
}

export async function driveAdapter(svc) {
  const [{ data: stored }, { data: map }, { data: projects }] = await Promise.all([
    svc.from("app_settings").select("value").eq("key", "drive_oauth").maybeSingle(),
    svc.from("app_settings").select("value").eq("key", "drive_map").maybeSingle(),
    svc.from("projects").select("name"),
  ]);
  const cfg = loadDriveCfg(stored?.value || null);
  if (!driveReady(cfg)) return { ready: false, reason: "Google Drive غير مربوط" };
  return {
    ready: true,
    rootName: stored?.value?.root_name || "",
    projectMap: map?.value && typeof map.value === "object" ? map.value : {},
    projects: (projects || []).map((p) => p.name),
    listPage: (folderId, pageToken) => listIndexPage(cfg, folderId, pageToken),
  };
}

export async function readState(svc) {
  const { data } = await svc.from("app_settings").select("value").eq("key", STATE_KEY).maybeSingle();
  return data?.value && typeof data.value === "object" ? data.value : {};
}
export async function writeState(svc, value) {
  const { error } = await svc.from("app_settings").upsert({ key: STATE_KEY, value, updated_at: new Date().toISOString() });
  if (error) throw error;
}

/**
 * خطوة مزامنة واحدة (ضمن مهلة الطلب): يستأنف التشغيل المحفوظ أو يبدأ جديداً.
 * يرجع { done, busy?, run?, last? }
 */
export async function syncStep(svc, { by, restart = false, budgetMs = 20000, service = true } = {}) {
  const state = await readState(svc);
  const now = Date.now();
  if (state.lease_until && Date.parse(state.lease_until) > now) return { busy: true, run: state.run || null, last: state.last || null };

  let run = !restart && state.run && state.run.phase !== "done" ? state.run : newRun({ by });
  const lease = () => new Date(Date.now() + budgetMs + 40000).toISOString();
  await writeState(svc, { ...state, run, lease_until: lease() });

  const [db, drive] = [dbAdapter(svc, { service }), await driveAdapter(svc).catch((e) => ({ ready: false, reason: e?.message || "تعذّر الاتصال بـ Google Drive" }))];
  try {
    run = await runSyncStep(run, {
      db, drive, budgetMs,
      // نحفظ بعد كل دفعة: لو انقطع الطلب يُستأنف من آخر نقطة
      onProgress: (r) => writeState(svc, { ...state, run: r, lease_until: lease() }),
    });
  } catch (e) {
    await writeState(svc, { ...state, run, lease_until: null });
    throw e;
  }

  if (run.phase === "done") {
    const last = summarize(run);
    await writeState(svc, { last, run: null, lease_until: null });
    await svc.from("activity").insert([{ actor: run.by || by || "", action: "update", entity: "فهرس الأرشيف", label: summaryLabel(last) }]);
    return { done: true, last };
  }
  await writeState(svc, { ...state, run, lease_until: null });
  return { done: false, run };
}
