"use client";

// طلبات «حسابات الدخول» من صفحة الفريق (بجلسة الدخول)
import { supabase, isCloud } from "./supabase";

async function call(payload) {
  const headers = { "Content-Type": "application/json" };
  try {
    const { data } = supabase ? await supabase.auth.getSession() : { data: null };
    if (data?.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  } catch {}
  const r = await fetch("/api/team/auth-account", { method: "POST", headers, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  return { ...j, ok: r.ok && j.ok !== false, httpStatus: r.status };
}

// ينشئ حساب الدخول لبريد موظف إن لم يوجد. يرجع { ok, status: created|exists, message } أو { ok:false, code, error }
export async function ensureAuthAccount(email) {
  if (!isCloud || !email) return { ok: true, skipped: true };
  try { return await call({ action: "ensure", email }); }
  catch (e) { return { ok: false, code: "network", error: e?.message || "تعذّر الاتصال بالخادم." }; }
}

// الموظفون بلا حساب دخول: { ok, missing:[{id,name,email}] } أو { ok:false, code, error }
export async function auditAuthAccounts() {
  if (!isCloud) return { ok: true, missing: [] };
  try { return await call({ action: "audit" }); }
  catch (e) { return { ok: false, code: "network", error: e?.message || "تعذّر الاتصال بالخادم." }; }
}
