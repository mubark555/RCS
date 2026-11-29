"use client";

// مراقب الاستحقاقات: يفحص المهام والاجتماعات والفواتير دورياً ويولّد تنبيهات للبنود القريبة أو المتأخرة:
//   • كل بند يُسجَّل في مركز الإشعارات (الجرس)
//   • توست واحد مجمّع («عندك 5 بانتظار اعتمادك و3 قرارات جديدة») يفتح الجرس عند الضغط
// منع التكرار: لا يُعاد تنبيه سبق — مسجّل في سجل المستخدم (الجهاز + السحابة، فيبقى على أي جهاز
// وبعد «مسح الكل»)، أو موجود في الجرس (مقروءاً أو لا).
import { useEffect, useRef } from "react";
import { tasksStore, meetingsStore, invoicesStore, paymentsStore, notificationsStore, appSettings } from "@/lib/store";
import { summarizeAlerts, mergeAlerted } from "@/lib/alertSummary.mjs";
import { useNotifications } from "@/components/NotificationsProvider";
import { useRole } from "@/components/RoleProvider";
import { invoiceState, isDone } from "@/lib/constants";

const DAY = 86400000;
const ALERTED_KEY = "sp_alerted_v1";

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function readAlerted() {
  try { return JSON.parse(window.localStorage.getItem(ALERTED_KEY) || "{}"); } catch { return {}; }
}
function writeAlerted(obj) {
  try { window.localStorage.setItem(ALERTED_KEY, JSON.stringify(obj)); } catch {}
}

const cloudKey = (id) => `alerted_${id}`;

export default function DeadlineAlerts() {
  const { pushToast, reload: reloadNotifs, openBell } = useNotifications();
  const { role, canFinance, canApprove, scopeProjects, ready, viewer, decisionBlockFor } = useRole();
  const blockRef = useRef(decisionBlockFor);
  blockRef.current = decisionBlockFor;
  const ran = useRef(false);
  // scopeProjects مصفوفة جديدة في كل رسم — نعتمد على مفتاح نصّي ثابت حتى لا يُعاد ضبط المؤقّت باستمرار
  const scopeKey = scopeProjects ? scopeProjects.join("|") : "*";
  const scopeRef = useRef(scopeProjects);
  scopeRef.current = scopeProjects;
  const meName = viewer?.name || "";
  const meId = viewer?.id || "";

  useEffect(() => {
    // ننتظر جهوزية الأدوار. ممثل سيم (العميل) يتلقّى تنبيهات الاعتماد فقط
    if (!ready) return;
    const isClient = role === "client";

    let cancelled = false;

    async function scan() {
      const today = startOfDay(new Date());
      const now = Date.now();
      // سجل ما نُبّه عليه: الجهاز + المحفوظ للمستخدم سحابياً (حتى لا يتكرر على جهاز آخر)
      const cloud = meId ? await appSettings.get(cloudKey(meId)).catch(() => null) : null;
      const alerted = mergeAlerted(readAlerted(), cloud && typeof cloud === "object" ? cloud : {}, { now });
      // وما هو موجود أصلاً في الجرس (مقروءاً أو لا) لا يُعاد
      const inBell = new Set();
      try {
        const mine = await notificationsStore.listFor(viewer, 300);
        (mine || []).forEach((n) => n.title && inBell.add(n.title));
      } catch {}
      const fresh = [];

      // cat: تصنيف البند للتوست المجمّع (review | decision | overdue | soon | meeting | invoiceOverdue | invoiceSoon)
      const push = (rawKey, tone, message, cat) => {
        const key = `${meName}|${rawKey}`; // لكل مستخدم تنبيهاته (حتى على جهاز مشترك)
        if (alerted[key]) return;
        alerted[key] = now;
        if (inBell.has(message)) return; // مسجّل في الجرس من جلسة/جهاز سابق
        fresh.push({ tone, message, cat });
      };
      const scope = scopeRef.current;
      const inScope = (proj) => !scope || scope.includes(proj);

      // ---- المهام ----
      try {
        const tasks = await tasksStore.list();
        const me = meName;
        // دورة الاعتماد: طلبات المراجعة (لسيم) وقرارات الاعتماد (لڤيوليت)
        (tasks || []).filter((t) => inScope(t.project)).forEach((t) => {
          if (canApprove && t.status === "Pending Review" && !blockRef.current(t)) {
            push(`review:${t.id}:${t.ready_at || ""}`, "info", `بانتظار اعتمادك: ${t.task}`, "review");
          }
          if (!isClient && t.reviewed_at && (!me || t.assigned_to === me || t.ready_by === me || role === "manager")) {
            const recent = now - new Date(t.reviewed_at).getTime() < 7 * DAY;
            if (recent && t.status === "Revision Needed") push(`decision:${t.id}:${t.reviewed_at}`, "danger", `مطلوب تعديل: ${t.task}${t.review_note ? ` — ${t.review_note}` : ""}`, "decision");
            if (recent && t.status === "Approved") push(`decision:${t.id}:${t.reviewed_at}`, "success", `اعتمدت سيم: ${t.task}`, "decision");
          }
        });
        if (isClient) throw new Error("skip"); // لا تنبيهات تشغيلية للعميل
        (tasks || []).filter((t) => !isDone(t) && t.due_date && inScope(t.project)).forEach((t) => {
          const due = startOfDay(new Date(t.due_date));
          if (isNaN(due)) return;
          if (due < today) push(`task:${t.id}:overdue`, "danger", `مهمة متأخرة: ${t.task}`, "overdue");
          else if (due <= today + 3 * DAY) push(`task:${t.id}:soon`, "info", `مهمة قريبة الاستحقاق: ${t.task}`, "soon");
        });
      } catch {}

      // ---- الاجتماعات (خلال 24 ساعة) ----
      if (!isClient) try {
        const meetings = await meetingsStore.list();
        (meetings || []).filter((m) => m.status !== "Cancelled" && m.start_at && inScope(m.project)).forEach((m) => {
          const start = new Date(m.start_at).getTime();
          if (isNaN(start)) return;
          if (start >= now && start <= now + DAY) {
            const d = new Date(m.start_at);
            const time = d.toLocaleString("ar-SA-u-ca-gregory-nu-latn", { hour: "2-digit", minute: "2-digit" });
            push(`meeting:${m.id}:soon`, "info", `اجتماع قريب: ${m.title} — ${time}`, "meeting");
          }
        });
      } catch {}

      // ---- الفواتير (لأصحاب صلاحية المالية فقط) ----
      if (canFinance && !isClient) {
        try {
          const [invoices, payments] = await Promise.all([invoicesStore.list(), paymentsStore.list()]);
          const paidByInv = {};
          (payments || []).forEach((p) => { paidByInv[p.invoice_id] = (paidByInv[p.invoice_id] || 0) + (Number(p.amount) || 0); });
          (invoices || []).forEach((inv) => {
            if (inv.status === "مسودة" || inv.status === "ملغاة") return;
            const st = invoiceState(inv, paidByInv[inv.id] || 0);
            if (st.key === "paid") return;
            const due = inv.due_date ? startOfDay(new Date(inv.due_date)) : NaN;
            if (st.key === "overdue") push(`invoice:${inv.id}:overdue`, "danger", `فاتورة متأخرة السداد: ${inv.number} (${inv.project || "عام"})`, "invoiceOverdue");
            else if (!isNaN(due) && due <= today + 5 * DAY) push(`invoice:${inv.id}:soon`, "info", `فاتورة مستحقة قريباً: ${inv.number} (${inv.project || "عام"})`, "invoiceSoon");
          });
        } catch {}
      }

      writeAlerted(alerted);
      if (meId) appSettings.set(cloudKey(meId), alerted).catch(() => {});
      if (cancelled || !fresh.length) return;
      // سجّل كل بند في مركز الإشعارات، وتوست واحد مجمّع يفتح الجرس
      const sum = summarizeAlerts(fresh);
      if (sum) pushToast(`${sum.message}${sum.count > 1 ? " — اضغط للتفاصيل" : ""}`, sum.tone, { kind: "notif", onClick: openBell });
      for (const f of fresh) {
        // تنبيهات محسوبة لهذا المستخدم → تُحفظ له وحده
        await notificationsStore.send([meId], { kind: "info", entity: "تنبيه", title: f.message, body: "", read: false }).catch(() => {});
      }
      // حدّث مركز الإشعارات (الجرس) ليعكس التنبيهات الجديدة فوراً
      if (reloadNotifs) reloadNotifs().catch(() => {});
    }

    // فحص أولي بعد لحظة من التحميل، ثم كل 30 دقيقة
    const t0 = setTimeout(() => { if (!ran.current) { ran.current = true; scan(); } }, 2500);
    const iv = setInterval(scan, 30 * 60 * 1000);
    return () => { cancelled = true; clearTimeout(t0); clearInterval(iv); };
  }, [ready, role, canFinance, canApprove, scopeKey, meName, meId, pushToast, reloadNotifs, openBell]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
