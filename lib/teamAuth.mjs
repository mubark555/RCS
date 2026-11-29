// حسابات الدخول للموظفين (Supabase Auth) عندما يكون «Allow new users to sign up» مقفلاً:
// المدير يضيف الموظف من «الفريق» فيُنشأ حساب الدخول من الخادم بمفتاح الخدمة. (دوال نقية تُختبر)

export const normEmail = (s) => String(s || "").replace(/[\s ​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "").toLowerCase();

const HOW_KEY = "أضفه في Vercel ← مشروع vulet ← Settings ← Environment Variables باسم SUPABASE_SERVICE_ROLE_KEY (القيمة من Supabase ← Project Settings ← API ← service_role) ثم أعد النشر.";

export const MESSAGES = {
  created: "تم إنشاء حساب الدخول — يقدر يطلب رمز الدخول ببريده الحين.",
  exists: "حساب الدخول موجود — يقدر يطلب رمز الدخول ببريده.",
  service_key_missing: `إنشاء حسابات الدخول متوقف: مفتاح الخدمة SUPABASE_SERVICE_ROLE_KEY غير مضاف في الخادم. ${HOW_KEY} وحتى ذلك الحين: أرسل دعوة يدوياً من Supabase ← Authentication ← Users ← Invite user.`,
  not_in_team: "هذا البريد غير مضاف لأي موظف في قسم الفريق — احفظ الموظف ببريده أولاً.",
  suspended: "حساب هذا الموظف موقوف — فعّله أولاً ثم أنشئ حساب الدخول.",
  invalid_email: "صيغة البريد غير صحيحة.",
  forbidden: "إنشاء حسابات الدخول لمن يملك صلاحية تعديل «الفريق» فقط.",
};

// نتيجة auth.admin.createUser → created | exists | error
export function classifyCreate({ data, error } = {}) {
  if (!error && data?.user) return { status: "created", id: data.user.id };
  const msg = String(error?.message || "");
  const code = String(error?.code || "");
  if (code === "email_exists" || code === "user_already_exists" || /already (been )?registered|already exists/i.test(msg)) return { status: "exists" };
  return { status: "error", message: msg || "تعذّر إنشاء حساب الدخول." };
}

// موظفو الفريق (النشطون ولهم بريد) الذين لا يملكون حساب دخول في auth.users
export function missingAccounts(users = [], authEmails = []) {
  const have = new Set((authEmails || []).map(normEmail));
  return (users || [])
    .filter((u) => normEmail(u.email) && u.status !== "suspended" && !have.has(normEmail(u.email)))
    .map((u) => ({ id: u.id, name: u.name, email: normEmail(u.email) }));
}
