"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { supabase, isCloud } from "@/lib/supabase";
import { endSession } from "@/lib/sessions";
import { normalizeEmail } from "@/lib/authFlow.mjs";

// إن لم تُسترجع الجلسة المحفوظة خلال هذه المدة (متصفح عالق/تخزين تالف) نعرض شاشة الدخول بدل «جارٍ التحميل» للأبد
const SESSION_TIMEOUT_MS = 12000;

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(isCloud); // في الوضع المحلي لا انتظار
  const [initError, setInitError] = useState(""); // تعذّر استرجاع الجلسة المحفوظة

  useEffect(() => {
    if (!isCloud) {
      setLoading(false);
      return;
    }
    let alive = true;
    let settled = false;
    const done = (s, err = "") => {
      if (!alive || settled) return;
      settled = true;
      setSession(s || null);
      setInitError(err);
      setLoading(false);
    };
    const timer = setTimeout(() => done(null, "تعذّر استرجاع جلستك السابقة على هذا الجهاز. سجّل دخولك من جديد."), SESSION_TIMEOUT_MS);
    supabase.auth.getSession()
      .then(({ data }) => done(data?.session))
      .catch(() => done(null, "تعذّر استرجاع جلستك السابقة على هذا الجهاز. سجّل دخولك من جديد."));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      if (s) setInitError("");
      // جلسة وصلت بعد انتهاء المهلة (مثلاً: اتصال بطيء) — نعتمدها
      if (!settled && alive) { settled = true; setLoading(false); }
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      sub?.subscription?.unsubscribe?.();
    };
  }, []);

  const value = {
    isCloud,
    loading,
    initError,
    session,
    authEmail: session?.user?.email || null,
    // في الوضع المحلي التجريبي يعتبر المستخدم مسجّلاً دائماً
    authed: isCloud ? !!session : true,
    // إرسال رمز تحقق (OTP) إلى البريد — بلا رابط، رمز مكوّن من 6 أرقام
    async signInWithEmail(email) {
      if (!isCloud) return { error: null };
      const addr = normalizeEmail(email);
      // فحص مسبق: لا نرسل رمزاً (ولا ننشئ حساباً) لبريد غير مضاف في الفريق أو موقوف.
      // إن لم تُشغَّل ترقية الحماية بعد (الدالة غير موجودة) نكمل كالمعتاد.
      try {
        const { data, error } = await supabase.rpc("can_request_login", { p_email: addr });
        if (!error && data === false) {
          return { error: { message: "هذا البريد غير مضاف في النظام أو موقوف — تواصل مع مدير النظام." } };
        }
      } catch {}
      // emailRedirectTo: لو ضغط الموظف الرابط بدل الرمز يرجع لنفس النظام (إن لم يكن الرابط مسموحاً في Supabase يُستخدم Site URL)
      return supabase.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: typeof window !== "undefined" ? window.location.origin : undefined } });
    },
    // التحقق من الرمز الذي أدخله المستخدم
    async verifyOtp(email, token) {
      if (!isCloud) return { error: null };
      return supabase.auth.verifyOtp({ email: normalizeEmail(email), token: String(token || "").replace(/\D/g, ""), type: "email" });
    },
    async signOut() {
      await endSession().catch(() => {}); // توثيق وقت الخروج قبل إنهاء الجلسة
      if (isCloud) await supabase.auth.signOut();
    },
  };

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  return (
    useContext(AuthCtx) || {
      isCloud: false,
      loading: false,
      initError: "",
      session: null,
      authEmail: null,
      authed: true,
      signInWithEmail: async () => ({ error: null }),
      verifyOtp: async () => ({ error: null }),
      signOut: async () => {},
    }
  );
}
