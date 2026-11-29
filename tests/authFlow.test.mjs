import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeEmail, looksLikeEmail, authErrorAr, RESEND_SECONDS, NET_ERR } from "../lib/authFlow.mjs";

test("توحيد البريد: أحرف صغيرة بلا مسافات ولا محارف خفية من النسخ واللصق", () => {
  assert.equal(normalizeEmail("  Lujain@SeemPrime.sa "), "lujain@seemprime.sa");
  assert.equal(normalizeEmail("‏lujain@seemprime.sa‎"), "lujain@seemprime.sa"); // علامات اتجاه الكتابة
  assert.equal(normalizeEmail("lujain@seemprime.sa "), "lujain@seemprime.sa");      // مسافة غير قابلة للكسر
  assert.equal(normalizeEmail("lu jain@seemprime.sa\t\n"), "lujain@seemprime.sa");
  assert.equal(normalizeEmail("﻿x@y.com"), "x@y.com");
  assert.equal(normalizeEmail(null), "");
  assert.ok(looksLikeEmail("a@b.co"));
  assert.ok(!looksLikeEmail("lujain"));
});

test("مهلة إعادة الإرسال لا تقل عن مهلة Supabase الافتراضية", () => {
  assert.ok(RESEND_SECONDS >= 60);
});

test("أخطاء Supabase Auth تظهر بالعربي", () => {
  assert.match(authErrorAr({ message: "For security purposes, you can only request this after 42 seconds.", code: "over_request_rate_limit", status: 429 }), /انتظر 42 ثانية/);
  assert.match(authErrorAr({ message: "email rate limit exceeded", code: "over_email_send_rate_limit", status: 429 }), /للحد المسموح لإرسال رموز الدخول/);
  assert.match(authErrorAr({ message: "Signups not allowed for otp", code: "otp_disabled", status: 422 }), /حساب الدخول لبريدك ما انشأ بعد.*إصلاح حساب الدخول/);
  assert.match(authErrorAr({ message: "Error sending magic link email", status: 500 }), /إعدادات البريد/);
  assert.match(authErrorAr({ message: "Unable to validate email address: invalid format", code: "email_address_invalid" }), /صيغة البريد/);
  assert.match(authErrorAr({ message: "Token has expired or is invalid", code: "otp_expired", status: 403 }, "verify"), /آخر رمز وصلك/);
  assert.equal(authErrorAr({ message: "Failed to fetch" }), NET_ERR);
  assert.equal(authErrorAr({ message: "هذا البريد غير مضاف في النظام أو موقوف — تواصل مع مدير النظام." }), "هذا البريد غير مضاف في النظام أو موقوف — تواصل مع مدير النظام.");
  // رسالة إنجليزية غير معروفة لا تظهر كما هي
  assert.doesNotMatch(authErrorAr({ message: "Something weird happened" }), /[a-z]/i);
  assert.doesNotMatch(authErrorAr({ message: "Something weird happened" }, "verify"), /[a-z]/i);
});
