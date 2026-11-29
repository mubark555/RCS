// التحقق من المستخدم في مسارات الخادم: جلسة دخول صالحة لعضو نشط + صلاحياته الفعلية
// (نفس مصفوفة الصلاحيات المستخدمة في الواجهة: افتراضي الدور ← المالية القديمة ← التخصيص لكل شخص)

import { createClient } from "@supabase/supabase-js";
import { isActiveUserEmail } from "@/lib/notifyGuard.mjs";
import { resolvePerms } from "@/lib/permissions";

export async function authorizeRequest(req) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return { error: "متاح في الوضع السحابي فقط.", status: 503 };
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return { error: "يجب تسجيل الدخول.", status: 401 };
  const sb = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: who, error } = await sb.auth.getUser(token);
  if (error || !who?.user?.email) return { error: "جلسة الدخول غير صالحة.", status: 401 };
  const [{ data: users }, { data: perms }, { data: fin }] = await Promise.all([
    sb.from("users").select("*"),
    sb.from("app_settings").select("value").eq("key", "permissions").maybeSingle(),
    sb.from("app_settings").select("value").eq("key", "finance_access").maybeSingle(),
  ]);
  const email = who.user.email.trim().toLowerCase();
  if (!isActiveUserEmail(users, email)) return { error: "حسابك غير مخوّل.", status: 403 };
  const user = (users || []).find((u) => String(u.email || "").trim().toLowerCase() === email);
  return { sb, user, perms: resolvePerms(user, perms?.value || {}, fin?.value || null) };
}

// عميل قاعدة البيانات بمفتاح الخدمة (يتجاوز RLS) — للخادم فقط. null إن لم يكن المفتاح مضبوطاً.
export function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}
