// تشغيل النسخة الشهرية يدوياً لشهر محدد (لمن يملك صلاحية المالية + تعديل «تخصيص النظام»)
// نفس منطق الكرون الشهري: مزامنة ← Excel إداري كامل ← رفع إلى Drive (بلا تكرار إن وُجد الملف).

import { atLeast } from "@/lib/permissions";
import { authorizeRequest, serviceClient } from "@/lib/serverAuth";
import { runMonthly } from "@/lib/archiveMonthlyRun";
import { SERVICE_KEY_MISSING } from "@/lib/archiveSync.mjs";
import { STATE_KEY } from "@/lib/archiveMonthly.mjs";

export const runtime = "nodejs";
export const maxDuration = 60;

const fail = (error, status, extra = {}) => Response.json({ error, ...extra }, { status });

export async function POST(req) {
  let body = {};
  try { body = await req.json(); } catch {}
  const auth = await authorizeRequest(req).catch(() => ({ error: "تعذّر التحقق من الهوية.", status: 500 }));
  if (auth.error) return fail(auth.error, auth.status);
  const s = auth.perms?.sections || {};
  if (!(atLeast(s.settings, "edit") && atLeast(s.finance, "view"))) return fail("النسخة الشهرية لأصحاب صلاحية المالية وتعديل «تخصيص النظام» فقط.", 403);
  const svc = serviceClient();
  if (!svc) return fail(SERVICE_KEY_MISSING.sync, 503, { code: "service_key_missing" });
  try {
    if (body.action === "status") {
      const { data } = await svc.from("app_settings").select("value").eq("key", STATE_KEY).maybeSingle();
      return Response.json({ state: data?.value || null, cron: Boolean(process.env.CRON_SECRET) });
    }
    if (!/^\d{4}-\d{2}$/.test(String(body.month || ""))) return fail("اختر الشهر بصيغة YYYY-MM.", 400);
    const { status, body: out } = await runMonthly(svc, { month: body.month, budgetMs: 25000 });
    return Response.json(out, { status: status === 202 ? 200 : status });
  } catch (e) {
    return fail(`تعذّر إنشاء النسخة الشهرية: ${e?.message || e}`, 500);
  }
}
