// مهمة مجدولة يومية (Vercel Cron — انظر vercel.json) للنسخة الشهرية من فهرس الأرشيف.
// Hobby يسمح بكرون يومي كحد أقصى، فنشغّله يومياً وينفّذ فقط أول الشهر بتوقيت الرياض
// (ويكمل الأيام التالية إن لم تكتمل المزامنة في الأول). آمن للتكرار.
// تشغيل يدوي لشهر محدد: GET /api/cron/archive-monthly?month=2026-11 مع Authorization: Bearer <CRON_SECRET>
// تحتاج على الخادم: CRON_SECRET + SUPABASE_SERVICE_ROLE_KEY، و Google Drive مربوط.

import { serviceClient } from "@/lib/serverAuth";
import { runMonthly } from "@/lib/archiveMonthlyRun";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOW = "أضفه في Vercel ← مشروع vulet ← Settings ← Environment Variables ثم أعد النشر.";

async function handle(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ ok: false, error: `CRON_SECRET غير مضبوط. ${HOW}` }, { status: 503 });
  if ((req.headers.get("authorization") || "") !== `Bearer ${secret}`) return Response.json({ ok: false, error: "غير مصرّح." }, { status: 401 });
  const svc = serviceClient();
  if (!svc) return Response.json({ ok: false, error: `SUPABASE_SERVICE_ROLE_KEY غير مضبوط. ${HOW}` }, { status: 503 });
  const month = new URL(req.url).searchParams.get("month") || undefined;
  try {
    const { status, body } = await runMonthly(svc, { month });
    return Response.json(body, { status });
  } catch (e) {
    const msg = e?.message || String(e);
    try {
      const { data } = await svc.from("app_settings").select("value").eq("key", "archive_monthly").maybeSingle();
      await svc.from("app_settings").upsert({ key: "archive_monthly", value: { ...(data?.value || {}), last_error: msg, updated_at: new Date().toISOString() } });
    } catch {}
    return Response.json({ ok: false, error: msg }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
