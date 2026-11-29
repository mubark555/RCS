// مزامنة فهرس الأرشيف (لمن يملك تعديل «تخصيص النظام»): يمر على كل الملفات ويعمل upsert آمن للتكرار.
// الواجهة تستدعي action=step مراراً حتى done=true (كل طلب يعالج دفعات ضمن مهلة Vercel ويحفظ نقطة الاستئناف).
// يعمل بجلسة المدير نفسه إن لم يكن SUPABASE_SERVICE_ROLE_KEY مضبوطاً (file_index_backfill — security definer)؛
// المفتاح يضيف فقط كشف ملفات Drive المحذوفة من خارج النظام.

import { atLeast } from "@/lib/permissions";
import { authorizeRequest, serviceClient } from "@/lib/serverAuth";
import { syncStep, readState } from "@/lib/archiveSyncDb";

export const runtime = "nodejs";
export const maxDuration = 60;

const fail = (error, status, extra = {}) => Response.json({ error, ...extra }, { status });

export async function POST(req) {
  let body = {};
  try { body = await req.json(); } catch {}
  const action = body?.action || "status";

  const auth = await authorizeRequest(req).catch(() => ({ error: "تعذّر التحقق من الهوية.", status: 500 }));
  if (auth.error) return fail(auth.error, auth.status);
  if (!atLeast(auth.perms?.sections?.settings, "edit")) return fail("مزامنة الفهرس لمن يملك تعديل «تخصيص النظام» فقط.", 403);

  const svc = serviceClient();
  const client = svc || auth.sb;

  try {
    if (action === "status") {
      const s = await readState(client);
      return Response.json({ configured: true, service: Boolean(svc), run: s.run || null, last: s.last || null, busy: Boolean(s.lease_until && Date.parse(s.lease_until) > Date.now()) });
    }
    if (action === "step" || action === "restart") {
      const r = await syncStep(client, { by: auth.user?.name || "", restart: action === "restart", budgetMs: 20000, service: Boolean(svc) });
      return Response.json(r);
    }
    return fail("إجراء غير معروف.", 400);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/file_index_backfill/.test(msg) && /(does not exist|schema cache|not find)/i.test(msg)) {
      return fail("التعبئة التلقائية غير مفعّلة في قاعدة البيانات — شغّل supabase/migrations/2026-11-29-file-index-autofill.sql من Supabase ← SQL Editor.", 503);
    }
    if (/file_index_upsert_many|file_index_mark_missing|archive_sync_seen/.test(msg) && /(does not exist|schema cache|not find)/i.test(msg)) {
      return fail("فهرس الأرشيف غير مفعّل في قاعدة البيانات — شغّل supabase/migrations/2026-11-28-file-index.sql من Supabase ← SQL Editor.", 503);
    }
    return fail(`تعذّرت المزامنة: ${msg}`, 500);
  }
}
