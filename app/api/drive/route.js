// مسار Google Drive (سيرفر فقط): ربط حساب Google، والتصفّح والرفع والحذف داخل المجلد الرئيسي.
// الحماية: جلسة دخول صالحة لمستخدم نشط، وصلاحيته على قسم «Google Drive» (اطلاع/تعديل)
// تُحسب من مصفوفة الصلاحيات نفسها المستخدمة في الواجهة. الربط وإلغاؤه لمن يملك تعديل «تخصيص النظام».

import { SERVICE_KEY_MISSING } from "@/lib/archiveSync.mjs";
import { createClient } from "@supabase/supabase-js";
import { isActiveUserEmail } from "@/lib/notifyGuard.mjs";
import { resolvePerms, atLeast } from "@/lib/permissions";
import {
  driveConfig, driveReady, listChildren, trailOf, ensurePath, startUpload, trash,
  authUrl, exchangeCode, revokeToken, seal, unseal, signState, readState, folderIdFrom, accountOf, folderInfo,
  fileMeta, FOLDER_MIME, loadDriveCfg,
} from "@/lib/googleDrive.mjs";
import { driveEntry, drivePathText, ARCHIVE_FOLDER } from "@/lib/driveIndex.mjs";
import { activityLabel } from "@/lib/fileIndexEntries.mjs";

export const runtime = "nodejs";
const STORE_KEY = "drive_oauth"; // { enc, email, root, root_name, connected_at, by } — رمز التحديث مشفّر

async function authorize(req) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return { error: "Google Drive متاح في الوضع السحابي فقط.", status: 503 };
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return { error: "يجب تسجيل الدخول.", status: 401 };
  const sb = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: who, error } = await sb.auth.getUser(token);
  if (error || !who?.user?.email) return { error: "جلسة الدخول غير صالحة.", status: 401 };
  const [{ data: users }, { data: perms }, { data: fin }, { data: stored }] = await Promise.all([
    sb.from("users").select("*"),
    sb.from("app_settings").select("value").eq("key", "permissions").maybeSingle(),
    sb.from("app_settings").select("value").eq("key", "finance_access").maybeSingle(),
    sb.from("app_settings").select("value").eq("key", STORE_KEY).maybeSingle(),
  ]);
  const email = who.user.email.trim().toLowerCase();
  if (!isActiveUserEmail(users, email)) return { error: "حسابك غير مخوّل.", status: 403 };
  const user = (users || []).find((u) => String(u.email || "").trim().toLowerCase() === email);
  const p = resolvePerms(user, perms?.value || {}, fin?.value || null);
  return {
    sb, user, level: p.sections.drive || "none", admin: atLeast(p.sections.settings, "edit"), stored: stored?.value || null,
    // مجلد «الأرشيف» (النسخ الشهرية الإدارية الكاملة للفهرس) لمن يملك المالية + تعديل التخصيص فقط
    archiveAdmin: atLeast(p.sections.settings, "edit") && atLeast(p.sections.finance, "view"),
  };
}

// الإعداد الفعلي: مفاتيح البيئة + الحساب المربوط
const loadCfg = (stored) => loadDriveCfg(stored);

// ---------- فهرس الأرشيف ----------
// الكتابة في file_index لملفات Drive من الخادم فقط (مفتاح service role) بعد التحقق من الملف عبر Drive API.
function serviceDb() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}

async function indexContext(sb) {
  const [{ data: map }, { data: projects }] = await Promise.all([
    sb.from("app_settings").select("value").eq("key", "drive_map").maybeSingle(),
    sb.from("projects").select("name"),
  ]);
  return { projectMap: map?.value && typeof map.value === "object" ? map.value : {}, projects: (projects || []).map((p) => p.name) };
}

// يسجّل ملف Drive في الفهرس + سجل الأنشطة. يرجع { indexed, archive_code } ولا يرمي خطأ أبداً.
// ملفات Drive تُكتب في الفهرس من الخادم فقط (مفتاح الخدمة) — لا يملك المتصفح تعديل صفوف Drive
async function recordDriveFile(cfg, auth, id) {
  const svc = serviceDb();
  if (!svc) return { indexed: false, reason: SERVICE_KEY_MISSING.drive };
  const f = await fileMeta(cfg, id);
  if (f.mimeType === FOLDER_MIME) return { indexed: false, reason: "مجلد" };
  const trail = await trailOf(cfg, (f.parents || [])[0]); // يرفض أي ملف خارج المجلد الرئيسي
  if (trail[0]?.name === ARCHIVE_FOLDER) return { indexed: false }; // النسخ الإدارية لا تدخل الفهرس
  const ctx = await indexContext(svc);
  const entry = driveEntry(f, {
    trail, rootName: auth.stored?.root_name || "", ...ctx,
    uploader: { name: auth.user?.name || "", email: auth.user?.email || "", role: auth.user?.role || "" },
  });
  if (entry.task_title) {
    let q = svc.from("tasks").select("id").eq("task", entry.task_title).limit(1);
    if (entry.project) q = q.eq("project", entry.project);
    const { data: t } = await q;
    if (t?.[0]?.id) entry.task_id = String(t[0].id);
  }
  const { data: row, error } = await svc.rpc("file_index_upsert", { p: entry });
  if (error) return { indexed: false, reason: error.message };
  if (row?._inserted) {
    await svc.from("activity").insert([{ actor: auth.user?.name || "", action: "create", entity: "ملف", label: activityLabel(row), entity_id: row.id, project: row.project || "" }]);
  }
  return { indexed: true, archive_code: row?.archive_code || "" };
}

// عند نقل ملف/مجلد لسلة Drive: الصفوف المطابقة في الفهرس تصير «محذوف» (بدون حذف الصف)
async function markDriveDeleted(auth, { id, folderPath }) {
  const svc = serviceDb();
  if (!svc) return SERVICE_KEY_MISSING.driveTrash;
  const by = auth.user?.name || "";
  const now = new Date().toISOString();
  let q = svc.from("file_index").select("*").eq("source", "drive").eq("status", "active");
  q = folderPath ? q.like("drive_path", `${folderPath.replace(/[%_\\]/g, "\\$&")} / %`) : q.eq("source_ref", id);
  const { data: rows } = await q;
  for (const r of rows || []) {
    const { data: row } = await svc.rpc("file_index_upsert", { p: { source: "drive", source_ref: r.source_ref, status: "deleted", deleted_by: by, deleted_at: now } });
    if (row) await svc.from("activity").insert([{ actor: by, action: "delete", entity: "ملف", label: activityLabel(row), entity_id: row.id, project: row.project || "" }]);
  }
}

const NEED = { status: "view", list: "view", trail: "view", ensure: "edit", upload: "edit", trash: "edit", record: "edit", connect: "admin", finish: "admin", disconnect: "admin" };
const fail = (error, status) => Response.json({ error }, { status });

export async function POST(req) {
  let body;
  try {
    body = await req.json();
  } catch {
    return fail("طلب غير صالح.", 400);
  }
  const need = NEED[body?.action];
  if (!need) return fail("إجراء غير معروف.", 400);

  const auth = await authorize(req).catch(() => ({ error: "تعذّر التحقق من الهوية.", status: 500 }));
  if (auth.error) return fail(auth.error, auth.status);
  if (need === "admin" ? !auth.admin : !atLeast(auth.level, need)) return fail("لا تملك صلاحية على هذا الإجراء في Google Drive.", 403);

  const cfg = loadCfg(auth.stored);
  const { action } = body;
  const origin = req.headers.get("origin") || new URL(req.url).origin;

  try {
    if (action === "status") {
      return Response.json({
        ready: driveReady(cfg),
        mode: cfg?.mode || null,
        canConnect: auth.admin && cfg?.mode === "oauth",
        admin: auth.admin,
        account: cfg?.mode === "oauth" ? auth.stored?.email || "" : cfg?.email || "",
        rootName: auth.stored?.root_name || "",
        redirectUri: `${origin}/drive`,
      });
    }

    if (action === "connect") {
      if (cfg?.mode !== "oauth") return fail("أضف GOOGLE_OAUTH_CLIENT_ID و GOOGLE_OAUTH_CLIENT_SECRET في إعدادات Vercel أولاً.", 503);
      const root = folderIdFrom(body.folder);
      if (!root) return fail("الصق رابط المجلد الرئيسي في Drive (يحتوي على /folders/).", 400);
      const redirectUri = `${origin}/drive`;
      const state = signState(cfg, { uid: auth.user?.id, root, redirectUri, exp: Date.now() + 15 * 60000 });
      return Response.json({ url: authUrl(cfg, { redirectUri, state }) });
    }

    if (action === "finish") {
      if (cfg?.mode !== "oauth") return fail("ربط حساب Google غير مفعّل في الخادم.", 503);
      const st = readState(cfg, body.state);
      if (!st || st.uid !== auth.user?.id) return fail("انتهت صلاحية طلب الربط أو بدأه شخص آخر — أعد المحاولة.", 400);
      const refreshToken = await exchangeCode(cfg, { code: String(body.code || ""), redirectUri: st.redirectUri });
      const linked = { ...cfg, refreshToken, root: st.root };
      const [me, folder] = await Promise.all([accountOf(linked), folderInfo(linked, st.root)]);
      const value = { enc: seal(cfg, refreshToken), email: me.emailAddress || "", root: folder.id, root_name: folder.name, connected_at: new Date().toISOString(), by: auth.user?.name || "" };
      const { error } = await auth.sb.from("app_settings").upsert({ key: STORE_KEY, value, updated_at: new Date().toISOString() });
      if (error) return fail(`تعذّر حفظ الربط: ${error.message}`, 500);
      return Response.json({ ok: true, account: value.email, rootName: value.root_name });
    }

    if (action === "disconnect") {
      if (cfg?.refreshToken && !process.env.GOOGLE_OAUTH_REFRESH_TOKEN) await revokeToken(cfg.refreshToken);
      await auth.sb.from("app_settings").upsert({ key: STORE_KEY, value: null, updated_at: new Date().toISOString() });
      return Response.json({ ok: true });
    }

    if (!driveReady(cfg)) return fail("Google Drive غير مربوط بعد.", 503);
    const { id, parent, names, name, mime, size } = body;
    // حماية مجلد «الأرشيف» الإداري: لا يُعرض ولا يُفتح ولا يُرفع إليه إلا لأصحاب المالية + التخصيص
    if (!auth.archiveAdmin) {
      const target = action === "ensure" || action === "upload" ? parent : id;
      const top = target && target !== "root" ? (await trailOf(cfg, target))[0] : null;
      const firstName = String((Array.isArray(names) ? names : [])[0] || "").replace(/[\\/]+/g, "-").trim();
      if (top?.name === ARCHIVE_FOLDER || (action === "ensure" && (!parent || parent === "root") && firstName === ARCHIVE_FOLDER)) {
        return fail("هذا المجلد إداري (النسخ الشهرية لفهرس الأرشيف) ومتاح لأصحاب صلاحية المالية وتخصيص النظام فقط.", 403);
      }
    }
    if (action === "list") {
      const trail = await trailOf(cfg, id);
      let items = await listChildren(cfg, id);
      if (!auth.archiveAdmin && (!id || id === "root")) items = items.filter((x) => !(x.kind === "folder" && x.name === ARCHIVE_FOLDER));
      return Response.json({ items, trail });
    }
    if (action === "trail") return Response.json({ trail: await trailOf(cfg, id) });
    if (action === "ensure") {
      const clean = (Array.isArray(names) ? names : []).map((n) => String(n || "").replace(/[\\/]+/g, "-").trim()).filter(Boolean).slice(0, 6);
      return Response.json({ id: await ensurePath(cfg, parent, clean) });
    }
    if (action === "upload") {
      if (!name) return fail("اسم الملف مطلوب.", 400);
      const url = await startUpload(cfg, { parent, name: String(name).slice(0, 250), mime, size, origin });
      return Response.json({ url });
    }
    if (action === "record") {
      if (!id) return fail("معرّف الملف مطلوب.", 400);
      try {
        return Response.json(await recordDriveFile(cfg, auth, String(id)));
      } catch (e) {
        if (e?.status === 403) return fail(e.message, 403);
        return Response.json({ indexed: false, reason: e?.message || "تعذّر تسجيل الملف في الفهرس." });
      }
    }
    if (action === "trash") {
      // نحفظ المسار قبل الحذف (للمجلدات: كل ما بداخلها يصير محذوفاً في الفهرس)
      let folderPath = "";
      try {
        const meta = await fileMeta(cfg, id);
        if (meta.mimeType === FOLDER_MIME) folderPath = drivePathText(auth.stored?.root_name || "", await trailOf(cfg, id));
      } catch {}
      await trash(cfg, id);
      const index_warning = await markDriveDeleted(auth, { id, folderPath }).catch((e) => `تعذّر تحديث فهرس الأرشيف: ${e?.message || e}`);
      return Response.json({ ok: true, ...(index_warning ? { index_warning } : {}) });
    }
  } catch (e) {
    return fail(e?.message || "خطأ في Google Drive.", e?.status && e.status < 600 ? e.status : 500);
  }
}
