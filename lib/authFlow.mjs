// مسار الدخول: توحيد البريد + ترجمة أخطاء Supabase Auth إلى رسائل عربية واضحة (دوال نقية تُختبر بـ node --test).

// المدة بين طلبات الرمز لنفس البريد. Supabase يرفض الطلب قبل 60 ثانية افتراضياً
// («For security purposes, you can only request this after N seconds»)، فلا نسمح بإعادة الإرسال قبلها.
export const RESEND_SECONDS = 60;

// محارف خفية تأتي مع النسخ واللصق (اتجاه الكتابة، مسافات بلا عرض، المسافة غير القابلة للكسر…)
const INVISIBLE = /[\s ​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

// بريد موحّد: بلا مسافات أو محارف خفية، وبأحرف صغيرة (Supabase يخزّن البريد بأحرف صغيرة)
export function normalizeEmail(s) {
  return String(s || "").replace(INVISIBLE, "").toLowerCase();
}

export const looksLikeEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || ""));

export const NET_ERR = "تعذّر الاتصال بالخادم. تحقق من الإنترنت، أو تواصل مع مدير النظام (قد تكون قاعدة البيانات متوقفة مؤقتاً).";

/**
 * رسالة عربية لخطأ من Supabase Auth.
 * @param {{message?: string, code?: string, status?: number}|string} err
 * @param {"send"|"verify"} stage
 * @returns {string}
 */
export function authErrorAr(err, stage = "send") {
  const m = String((typeof err === "string" ? err : err?.message) || "");
  const code = String((typeof err === "object" && err?.code) || "");
  const status = typeof err === "object" ? Number(err?.status) || 0 : 0;

  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(m)) return NET_ERR;

  // مهلة بين الطلبات لنفس البريد
  const wait = m.match(/after (\d+) seconds?/i);
  if (wait || code === "over_request_rate_limit" && stage === "send") {
    const n = wait ? Number(wait[1]) : RESEND_SECONDS;
    return `طلبت رمزاً قبل قليل. انتظر ${n} ثانية ثم اضغط «إعادة الإرسال» — وتأكد من آخر رسالة وصلتك (والبريد غير المرغوب).`;
  }
  // حد إرسال الرسائل على مستوى المشروع
  if (code === "over_email_send_rate_limit" || /email rate limit|rate limit exceeded|too many (requests|emails)/i.test(m) || status === 429) {
    return "وصل النظام للحد المسموح لإرسال رموز الدخول مؤقتاً. حاول بعد دقائق، وإن تكرر تواصل مع مدير النظام.";
  }
  // التسجيل مقفل في Supabase والبريد ليس له حساب دخول بعد
  if (code === "signup_disabled" || code === "otp_disabled" || /signups? not allowed|signup.*disabled|user not found/i.test(m)) {
    return "حساب الدخول لبريدك ما انشأ بعد. تواصل مع مدير النظام ليضغط «إصلاح حساب الدخول» بجانب اسمك في صفحة الفريق، ثم اطلب الرمز من جديد.";
  }
  // تعذّر إرسال البريد من الخادم (إعدادات SMTP)
  if (/error sending|smtp|sending (magic link|confirmation|recovery)|email.*(send|deliver)/i.test(m)) {
    return "تعذّر إرسال رسالة الدخول من الخادم. تواصل مع مدير النظام لمراجعة إعدادات البريد.";
  }
  if (code === "email_address_invalid" || /invalid.*email|email.*invalid|unable to validate email/i.test(m)) {
    return "صيغة البريد غير صحيحة. اكتب البريد كاملاً مثل name@seemprime.sa";
  }
  // الرمز
  if (stage === "verify" || code === "otp_expired" || /token has expired|expired|invalid (otp|token)|otp/i.test(m)) {
    return "الرمز غير صحيح أو انتهت صلاحيته. استخدم آخر رمز وصلك (كل طلب جديد يُلغي الرمز السابق)، أو اطلب رمزاً جديداً.";
  }
  if (/[؀-ۿ]/.test(m)) return m; // رسالة عربية من النظام نفسه
  return stage === "verify"
    ? "تعذّر التحقق من الرمز. حاول مرة ثانية، وإن تكرر تواصل مع مدير النظام."
    : "تعذّر إرسال رمز الدخول. حاول مرة ثانية، وإن تكرر تواصل مع مدير النظام.";
}
