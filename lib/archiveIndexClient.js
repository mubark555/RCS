"use client";

// طلبات فهرس الأرشيف للخادم (بجلسة الدخول)
import { supabase } from "./supabase";

export async function archiveIndexCall(path, payload) {
  const headers = { "Content-Type": "application/json" };
  try {
    const { data } = supabase ? await supabase.auth.getSession() : { data: null };
    const token = data?.session?.access_token;
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {}
  const r = await fetch(`/api/archive-index/${path}`, { method: "POST", headers, body: JSON.stringify(payload || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || "تعذّر الاتصال بالخادم."), { code: j.code, status: r.status });
  return j;
}

export const syncCall = (action) => archiveIndexCall("sync", { action });
