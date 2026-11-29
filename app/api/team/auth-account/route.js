// حسابات الدخول للموظفين عندما يكون التسجيل الذاتي مقفلاً في Supabase («Allow new users to sign up» = off):
//   action=ensure {email}  ← ينشئ حساب الدخول لبريد موظف نشط في «الفريق» (email_confirm=true)، وإن وُجد لا يفعل شيئاً
//   action=audit           ← قائمة الموظفين النشطين بلا حساب دخول
// الحماية: جلسة دخول لعضو نشط يملك تعديل «الفريق». يحتاج على الخادم: SUPABASE_SERVICE_ROLE_KEY.

import { createClient } from "@supabase/supabase-js";
import { isActiveUserEmail } from "@/lib/notifyGuard.mjs";
import { resolvePerms, atLeast } from "@/lib/permissions";
import { classifyCreate, missingAccounts, normEmail, MESSAGES } from "@/lib/teamAuth.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (code, status, extra = {}) => Response.json({ ok: false, code, error: MESSAGES[code] || code, ...extra }, { status });

async function authorize(req) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return { error: "متاح في الوضع السحابي فقط.", status: 503 };
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return { error: "يجب تسجيل الدخول.", status: 401 };
  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: who, error } = await sb.auth.getUser(token);
  if (error || !who?.user?.email) return { error: "جلسة الدخول غير صالحة.", status: 401 };
  const [{ data: users }, { data: perms }, { data: fin }] = await Promise.all([
    sb.from("users").select("*"),
    sb.from("app_settings").select("value").eq("key", "permissions").maybeSingle(),
    sb.from("app_settings").select("value").eq("key", "finance_access").maybeSingle(),
  ]);
  const email = normEmail(who.user.email);
  if (!isActiveUserEmail(users, email)) return { error: "حسابك غير مخوّل.", status: 403 };
  const me = (users || []).find((u) => normEmail(u.email) === email);
  const p = resolvePerms(me, perms?.value || {}, fin?.value || null);
  return { me, canTeam: atLeast(p.sections.team, "edit") };
}

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}

export async function POST(req) {
  let body = {};
  try { body = await req.json(); } catch {}
  const auth = await authorize(req).catch(() => ({ error: "تعذّر التحقق من الهوية.", status: 500 }));
  if (auth.error) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  if (!auth.canTeam) return fail("forbidden", 403);
  const svc = serviceClient();
  if (!svc) return fail("service_key_missing", 503);

  try {
    // الموظفون من قاعدة البيانات (لا نثق بقائمة المتصفح)
    const { data: team, error: tErr } = await svc.from("users").select("id,name,email,status");
    if (tErr) throw tErr;

    if (body.action === "audit") {
      const emails = [];
      for (let page = 1; page <= 20; page++) {
        const { data, error } = await svc.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) throw error;
        const list = data?.users || [];
        emails.push(...list.map((u) => u.email));
        if (list.length < 1000) break;
      }
      return Response.json({ ok: true, missing: missingAccounts(team, emails) });
    }

    const email = normEmail(body.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("invalid_email", 400);
    const member = (team || []).find((u) => normEmail(u.email) === email);
    if (!member) return fail("not_in_team", 404);
    if (member.status === "suspended") return fail("suspended", 409);

    const res = classifyCreate(await svc.auth.admin.createUser({ email, email_confirm: true, user_metadata: { name: member.name } }));
    if (res.status === "error") return Response.json({ ok: false, code: "error", error: `تعذّر إنشاء حساب الدخول: ${res.message}` }, { status: 502 });
    if (res.status === "created") {
      await svc.from("activity").insert([{ actor: auth.me?.name || "", action: "create", entity: "حساب دخول", label: `${member.name} — ${email}` }]);
    }
    return Response.json({ ok: true, status: res.status, email, message: MESSAGES[res.status] });
  } catch (e) {
    return Response.json({ ok: false, code: "error", error: `تعذّر الوصول لحسابات الدخول: ${e?.message || e}` }, { status: 500 });
  }
}
