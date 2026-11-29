// محوّلات محرك المزامنة (lib/archiveSync.mjs) لقاعدة Supabase و Google Drive — للخادم فقط.
// تُستخدم من مسار المزامنة اليدوي، ومن الكرون الشهري لاحقاً.

import { loadDriveCfg, driveReady, listIndexPage } from "@/lib/googleDrive.mjs";
import { runSyncStep, newRun, summarize, summaryLabel, SYNC_BY } from "@/lib/archiveSync.mjs";

export const STATE_KEY = "archive_sync"; // { run: {…قيد التشغيل}, last: {…آخر ملخص}, lease_until }

const missingTable = (e) => /(does not exist|schema cache|not find)/i.test(e?.message || "");
const ok = ({ data, error }) => { if (error) throw error; return data || []; };

export function dbAdapter(svc) {
  return {
    listFiles: async (off, n) => ok(await svc.from("files").select("*").order("created_at", { ascending: true }).order("id", { ascending: true }).range(off, off + n - 1)),
    listComments: async (off, n) => ok(await svc.from("task_comments").select("id,task_id,author,author_role,attachments,created_at").order("created_at", { ascending: true }).order("id", { ascending: true }).range(off, off + n - 1)),
    listChat: async (off, n) => {
      const r = await svc.from("chat_messages").select("id,channel,author,author_role,attachments,created_at").order("created_at", { ascending: true }).order("id", { ascending: true }).range(off, off + n - 1);
      if (r.error && missingTable(r.error)) throw Object.assign(new Error(r.error.message), { missingTable: true });
      return ok(r);
    },
    tasksByIds: async (ids) => (ids.length ? ok(await svc.from("tasks").select("id,task,project").in("id", ids)) : []),
    tasksByTitles: async (titles) => (titles.length ? ok(await svc.from("tasks").select("id,task,project").in("task", titles)) : []),
    projectsByIds: async (ids) => (ids.length ? ok(await svc.from("projects").select("id,name").in("id", ids)) : []),
    activitiesBetween: async (from, to) => ok(await svc.from("activity").select("actor,label,created_at").gte("created_at", from).lte("created_at", to).limit(5000)),
    upsertMany: async (entries, run) => {
      const { data, error } = await svc.rpc("file_index_upsert_many", { p: entries, p_run: run });
      if (error) throw error;
      return data || {};
    },
    markMissing: async (run, sources) => {
      const { data, error } = await svc.rpc("file_index_mark_missing", { p_run: run, p_sources: sources, p_by: SYNC_BY });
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
export async function syncStep(svc, { by, restart = false, budgetMs = 20000 } = {}) {
  const state = await readState(svc);
  const now = Date.now();
  if (state.lease_until && Date.parse(state.lease_until) > now) return { busy: true, run: state.run || null, last: state.last || null };

  let run = !restart && state.run && state.run.phase !== "done" ? state.run : newRun({ by });
  const lease = () => new Date(Date.now() + budgetMs + 40000).toISOString();
  await writeState(svc, { ...state, run, lease_until: lease() });

  const [db, drive] = [dbAdapter(svc), await driveAdapter(svc).catch((e) => ({ ready: false, reason: e?.message || "تعذّر الاتصال بـ Google Drive" }))];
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
