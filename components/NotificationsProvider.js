"use client";

import { useToastMuted } from "@/lib/toastPref";
import { postNotify } from "@/lib/notifyClient";
import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { onDataChange, notificationsStore, activityStore, appSettings, meetingsStore } from "@/lib/store";
import { DEFAULT_MEETING_MAIL, buildMeetingMail, relativeStart, reminderLabel, MEETING_MAIL_KINDS } from "@/lib/meetingMail.mjs";
import { useRole } from "@/components/RoleProvider";
import { eventRecipients, announceRecipients } from "@/lib/notifyTargets.mjs";
import { diffRecords } from "@/lib/activityCore.mjs";
import { STATUS_META, PRIORITY_META, HEALTH_META, APPROVAL_META } from "@/lib/constants";

// ترجمة القيم في تفاصيل سجل الأنشطة (In Progress ← قيد التنفيذ…)
const MEETING_STATUS_AR = { Scheduled: "مجدول", Done: "منتهي", Cancelled: "ملغى" };
function activityValueLabel(field, v) {
  if (field === "status") return STATUS_META[v]?.ar || MEETING_STATUS_AR[v] || v;
  if (field === "priority") return PRIORITY_META[v]?.ar || v;
  if (field === "health") return HEALTH_META[v]?.ar || v;
  if (field === "approval_status") return APPROVAL_META[v]?.ar || v;
  if (field === "start_at" && v) {
    try { return new Date(v).toLocaleString("ar-SA-u-ca-gregory", { dateStyle: "medium", timeStyle: "short" }); } catch {}
  }
  return v;
}

const NotifCtx = createContext(null);

const ACTION_AR = {
  create: { verb: "إضافة", tone: "success" },
  update: { verb: "تحديث", tone: "info" },
  delete: { verb: "حذف", tone: "danger" },
  approve: { verb: "اعتماد", tone: "success" },
  revision: { verb: "طلب تعديل", tone: "danger" },
  submit: { verb: "إرسال للمراجعة", tone: "info" },
  recall: { verb: "سحب للتعديل", tone: "info" },
};

// ربط اسم الكيان بمفتاح الحدث في الإعدادات
const ENTITY_EVENT = { "مستخدم": "person", "مشروع": "project", "مهمة": "task", "تسليم": "task", "مستهدف": "kpi", "اجتماع": "meeting" };
const ACTION_PHRASE = { create: "تمت إضافة", update: "تم تحديث", delete: "تم حذف", approve: "اعتماد", revision: "طلب تعديل على", submit: "طلب مراجعة سيم لـ" };

const ROLE_AR = { manager: "مدير", member: "عضو", client: "عميل" };

export const DEFAULT_NOTIFY = {
  emailEnabled: false,        // المفتاح الرئيسي لإشعارات البريد
  senderName: "",             // اسم المُرسِل الظاهر في البريد (فارغ = الافتراضي)
  recipientUsers: [],         // أسماء المستخدمين المستقبِلين (تُحلّ إلى إيميلاتهم)
  extraEmails: "",            // بريد إضافي خارجي (اختياري، يفصل بفاصلة)
  systemUrl: "",              // رابط النظام الظاهر في كل بريد (فارغ = رابط الموقع الحالي تلقائياً)
  sendToNewUser: true,        // إرسال إشعار «المستخدم» إلى بريد المستخدم نفسه (ترحيب)
  notifyAssignee: false,      // إرسال أيضاً للشخص المُسنَد (المهام)
  approvalEmails: true,       // بريد دورة الاعتماد: طلب المراجعة لممثل سيم، والقرار للمسؤول
  onCreateOnly: true,         // إرسال عند الإضافة فقط (لتجنّب الإزعاج)
  events: { person: true, project: true, task: true, kpi: true, meeting: true },
  // بريد الاجتماعات للحضور أنفسهم (دعوة / تحديث / إلغاء / تذكير)
  meetingMail: DEFAULT_MEETING_MAIL,
  // القالب الافتراضي — المتغيّرات: {الإجراء} {النوع} {الاسم} {الدور} {المسمى} {البريد} {المشروع}
  titleTemplate: "{الإجراء} {النوع}: {الاسم}",
  bodyTemplate: "{الإجراء} {النوع}: {الاسم}\nإشعار تلقائي من نظام سيم برايم لإدارة المشاريع.",
  // تخصيص رسالة لكل نوع حدث — لكل مفتاح { subject, body }.
  // الحقل الفارغ يرث القالب الافتراضي أعلاه.
  perEvent: {},
};

// استبدال المتغيّرات في القالب بقيم الحدث
export function renderTemplate(tpl, evt) {
  const phrase = ACTION_PHRASE[evt.action] || "تحديث";
  const rec = evt.record || {};
  return String(tpl || "")
    .split("{الإجراء}").join(phrase)
    .split("{النوع}").join(evt.entity || "")
    .split("{الاسم}").join(evt.label || "")
    .split("{الدور}").join(ROLE_AR[rec.role] || rec.role || "")
    .split("{المسمى}").join(rec.title || "")
    .split("{البريد}").join(rec.email || "")
    .split("{المشروع}").join(rec.project || (Array.isArray(rec.projects) ? rec.projects.join("، ") : "") || "")
    .replace(/:\s*(?=\n|$)/g, "")  // إزالة نقطتين معلّقتين عند غياب القيمة
    .replace(/[ \t]+/g, " ")
    .trim();
}

// رابط النظام: المضبوط في الإعدادات، وإلا رابط الموقع الحالي تلقائياً
export function systemUrlFrom(prefs) {
  const u = (prefs?.systemUrl || "").trim();
  if (u) return /^https?:\/\//i.test(u) ? u : `https://${u}`;
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

// يبني بريد HTML موحّداً: العنوان + النص + زر «فتح النظام» في الأسفل
export function buildEmailHtml(subject, bodyText, appUrl) {
  const link = appUrl
    ? `<div style="margin-top:24px;padding-top:16px;border-top:1px solid #eee;text-align:center">
        <a href="${appUrl}" style="display:inline-block;background:#E36A62;color:#fff;text-decoration:none;padding:11px 28px;border-radius:10px;font-weight:700;font-size:14px">فتح النظام</a>
        <div style="margin-top:10px;font-size:12px;color:#9a9a9a"><a href="${appUrl}" style="color:#9a9a9a;text-decoration:none">${appUrl}</a></div>
      </div>`
    : "";
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#23201C;max-width:520px;margin:auto">
      <h2 style="color:#E36A62;margin:0 0 10px">${subject}</h2>
      <div style="color:#555;font-size:14px;line-height:1.9;white-space:pre-line">${bodyText}</div>
      ${link}
    </div>`;
}

// يختار قالب العنوان/النص لحدثٍ ما: تخصيص النوع إن وُجد، وإلا الافتراضي
export function pickTemplates(prefs, entityKey) {
  const pe = (prefs.perEvent || {})[entityKey] || {};
  return {
    subject: (pe.subject && pe.subject.trim()) ? pe.subject : prefs.titleTemplate,
    body: (pe.body && pe.body.trim()) ? pe.body : prefs.bodyTemplate,
  };
}

// ======= كتالوج الإشعارات المحدّدة (نوع × إجراء) =======
export const NOTIF_ACTIONS = ["create", "update", "delete"];

// لكل نوع: اسم عربي للحدث، ونصوص عناوين واضحة لكل إجراء
export const NOTIF_CATALOG = [
  { entityKey: "person",  entity: "مستخدم", group: "المستخدمون والعملاء",
    labels: { create: "إضافة مستخدم / عميل جديد", update: "تعديل بيانات مستخدم", delete: "حذف مستخدم" } },
  { entityKey: "project", entity: "مشروع", group: "المشاريع",
    labels: { create: "إضافة مشروع جديد", update: "تعديل مشروع", delete: "حذف مشروع" } },
  { entityKey: "task",    entity: "مهمة", group: "المهام",
    labels: { create: "إضافة مهمة جديدة", update: "تعديل مهمة", delete: "حذف مهمة" } },
  { entityKey: "kpi",     entity: "مستهدف", group: "المستهدفات",
    labels: { create: "إضافة مستهدف جديد", update: "تعديل مستهدف", delete: "حذف مستهدف" } },
  { entityKey: "meeting", entity: "اجتماع", group: "الاجتماعات",
    labels: { create: "إضافة اجتماع جديد", update: "تعديل اجتماع", delete: "حذف اجتماع" } },
];

export const notifKey = (entityKey, action) => `${entityKey}_${action}`;

// يرجّع حالة إشعار محدّد (تشغيل + عنوان + نص)، مع توافق خلفي للإعدادات القديمة
export function getNotif(prefs, entityKey, action) {
  const n = (prefs.notifs || {})[notifKey(entityKey, action)];
  if (n) {
    return {
      on: !!n.on,
      subject: (n.subject && n.subject.trim()) ? n.subject : prefs.titleTemplate,
      body: (n.body && n.body.trim()) ? n.body : prefs.bodyTemplate,
    };
  }
  // توافق مع الإعدادات القديمة (events + onCreateOnly + perEvent)
  const legacyOn = !!(prefs.events || {})[entityKey] && (action === "create" || !prefs.onCreateOnly);
  const pe = (prefs.perEvent || {})[entityKey] || {};
  return {
    on: legacyOn,
    subject: (pe.subject && pe.subject.trim()) ? pe.subject : prefs.titleTemplate,
    body: (pe.body && pe.body.trim()) ? pe.body : prefs.bodyTemplate,
  };
}

let _toastSeq = 0;
// التوست: 3 ظاهرة كحد أقصى (الأقدم يختفي)، ومدة ظهور 5 ثوانٍ تقريباً
export const MAX_TOASTS = 3;
export const TOAST_MS = 5000;

const recLabelOf = (r) => (r ? r.name || r.title || r.task || "" : "");

export function NotificationsProvider({ children }) {
  const { users, viewer, projects } = useRole();
  const projectsRef = useRef([]);
  const viewerRef = useRef(null);
  const [items, setItems] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [open, setOpen] = useState(false);
  // «إيقاف الإشعارات المنبثقة» لهذا المستخدم: لا توست للإشعارات، وتبقى في الجرس
  const [toastMuted, setToastMutedPref] = useToastMuted(viewer?.id);
  const mutedRef = useRef(false);
  useEffect(() => { mutedRef.current = toastMuted; }, [toastMuted]);
  const [notifyPrefs, setNotifyPrefs] = useState(DEFAULT_NOTIFY);
  const timers = useRef({});
  const prefsRef = useRef(DEFAULT_NOTIFY);
  const usersRef = useRef([]);

  useEffect(() => { prefsRef.current = notifyPrefs; }, [notifyPrefs]);
  useEffect(() => { usersRef.current = users; }, [users]);
  useEffect(() => { projectsRef.current = projects || []; }, [projects]);
  useEffect(() => { viewerRef.current = viewer; }, [viewer]);

  // الجرس يعرض إشعارات المستخدم الحالي فقط
  const reload = useCallback(async () => {
    const list = await notificationsStore.listFor(viewerRef.current).catch(() => []);
    setItems(list);
  }, []);

  useEffect(() => { reload(); }, [reload, viewer?.id]);

  // تحميل إعدادات إشعارات البريد (مع ترحيل الحقل القديم recipients)
  // يُعاد التحميل بعد الدخول: قبل الدخول لا يقرأ المفتاح العام الإعدادات (محمية)، فبدون إعادة التحميل
  // تبقى الإعدادات الافتراضية طوال الجلسة وقد يحفظها المدير فوق الإعدادات الحقيقية.
  useEffect(() => {
    if (!viewer?.id) return;
    appSettings.get("notify").then((p) => {
      if (!p) return;
      const migrated = { ...DEFAULT_NOTIFY, ...p, events: { ...DEFAULT_NOTIFY.events, ...(p.events || {}) }, meetingMail: { ...DEFAULT_MEETING_MAIL, ...(p.meetingMail || {}) } };
      if (p.recipients && !p.extraEmails) migrated.extraEmails = p.recipients;
      if (!Array.isArray(migrated.recipientUsers)) migrated.recipientUsers = [];
      setNotifyPrefs(migrated);
    }).catch(() => {});
  }, [viewer?.id]);

  const saveNotifyPrefs = useCallback(async (patch) => {
    setNotifyPrefs((prev) => {
      const next = { ...prev, ...patch, events: { ...prev.events, ...(patch.events || {}) }, meetingMail: { ...DEFAULT_MEETING_MAIL, ...(prev.meetingMail || {}), ...(patch.meetingMail || {}) } };
      appSettings.set("notify", next).catch(() => {});
      return next;
    });
  }, []);

  const clearTimer = (id) => { if (timers.current[id]) { clearTimeout(timers.current[id]); delete timers.current[id]; } };

  // opts: { kind: "notif" | "feedback", onClick, duration }
  //   notif    = إشعار (تغيير بيانات، تنبيه، إعلان) — لا يظهر إن أوقف المستخدم الإشعارات المنبثقة
  //   feedback = نتيجة إجراء قام به المستخدم الآن (مثل: أُرسل البريد) — يظهر دائماً
  const pushToast = useCallback((message, tone = "info", opts = {}) => {
    if (opts.kind === "notif" && mutedRef.current) return;
    const id = ++_toastSeq;
    setToasts((t) => {
      const next = [...t, { id, message, tone, onClick: opts.onClick || null }];
      const drop = next.slice(0, Math.max(0, next.length - MAX_TOASTS));
      drop.forEach((x) => clearTimer(x.id));
      return next.slice(-MAX_TOASTS);
    });
    timers.current[id] = setTimeout(() => {
      setToasts((t) => t.filter((x) => x.id !== id));
      delete timers.current[id];
    }, opts.duration || TOAST_MS);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    clearTimer(id);
  }, []);

  const dismissAllToasts = useCallback(() => {
    setToasts((t) => { t.forEach((x) => clearTimer(x.id)); return []; });
  }, []);

  // فتح مركز الإشعارات (الجرس) — من التوست المجمّع مثلاً
  const openBell = useCallback(() => {
    setOpen(true);
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch {}
  }, []);

  // بريد دورة الاعتماد: موجّه للطرف المطلوب منه الإجراء فقط
  const sendWorkflowEmail = useCallback(async (evt) => {
    const p = prefsRef.current;
    if (!p.emailEnabled || p.approvalEmails === false) return;
    const t = evt.record || {};
    const emailOf = (name) => (usersRef.current.find((u) => u.name === name)?.email || "").trim();
    const set = new Set();
    let subject = "", body = "";
    const last = (Array.isArray(t.reviews) ? t.reviews : []).slice(-1)[0] || {};
    if (evt.action === "submit") {
      // ممثلو سيم في المشروع
      const proj = projectsRef.current.find((x) => x.name === t.project);
      const reps = proj ? (proj.clients?.length ? proj.clients : proj.client ? [proj.client] : []) : [];
      reps.forEach((n) => { const e = emailOf(n); if (e) set.add(e); });
      usersRef.current.filter((u) => u.role === "client" && (u.project === t.project || (u.projects || []).includes(t.project))).forEach((u) => { if (u.email) set.add(u.email.trim()); });
      subject = `بانتظار مراجعتك: ${t.task || ""}`;
      body = `أرسل ${last.by || "فريق ڤيوليت"} تسليماً لمراجعة سيم.\nالمشروع: ${t.project || "—"}${t.deliverable ? `\nالمخرج: ${t.deliverable}` : ""}${last.note ? `\nملاحظة: ${last.note}` : ""}\n\nافتح قسم «الاعتمادات» للاعتماد أو طلب التعديل.`;
    } else {
      [t.assigned_to, t.ready_by].forEach((n) => { const e = emailOf(n); if (e) set.add(e); });
      const ok = evt.action === "approve";
      subject = `${ok ? "تم اعتماد" : "مطلوب تعديل"}: ${t.task || ""}`;
      body = `${ok ? "اعتمد" : "طلب تعديلاً على"} ${last.by || "سيم"} التسليم.\nالمشروع: ${t.project || "—"}${last.note ? `\n${ok ? "ملاحظات" : "المطلوب"}: ${last.note}` : ""}`;
    }
    const to = [...set].filter((e) => e.includes("@"));
    if (!to.length) return;
    try {
      await postNotify({ to, subject, html: buildEmailHtml(subject, body, systemUrlFrom(p) + "/approvals"), fromName: (p.senderName || "").trim() || undefined });
    } catch {}
  }, []);

  // إرسال بريد الحدث حسب الإعدادات
  const maybeSendEmail = useCallback(async (evt, title) => {
    const p = prefsRef.current;
    if (!p.emailEnabled) return;
    if (["submit", "approve", "revision"].includes(evt.action)) { sendWorkflowEmail(evt); return; }
    const key = ENTITY_EVENT[evt.entity];
    if (!key) return;
    const nx = getNotif(p, key, evt.action);
    if (!nx.on) return;

    const set = new Set();
    // إيميلات المستخدمين المختارين
    (p.recipientUsers || []).forEach((name) => {
      const u = usersRef.current.find((x) => x.name === name);
      if (u?.email) set.add(u.email.trim());
    });
    // بريد إضافي خارجي
    (p.extraEmails || "").split(/[,\s;]+/).forEach((e) => { if (e && e.includes("@")) set.add(e.trim()); });
    // بريد المستخدم نفسه (رسالة ترحيب تصل للمستخدم الجديد على بريده)
    if (p.sendToNewUser && evt.entity === "مستخدم" && evt.record?.email && String(evt.record.email).includes("@")) {
      set.add(String(evt.record.email).trim());
    }
    // الشخص المُسنَد
    if (p.notifyAssignee && evt.record) {
      const name = evt.record.assigned_to || evt.record.holder;
      const u = usersRef.current.find((x) => x.name === name);
      if (u?.email) set.add(u.email.trim());
    }
    const to = [...set];
    if (!to.length) return;

    // العنوان والنص حسب تخصيص هذا الإشعار (أو الافتراضي)
    const subject = renderTemplate(nx.subject, evt) || title;
    const bodyText = renderTemplate(nx.body, evt);
    const html = buildEmailHtml(subject, bodyText, systemUrlFrom(p));
    try {
      await postNotify({ to, subject, html, fromName: (p.senderName || "").trim() || undefined });
    } catch {}
  }, []);

  // الاستماع لكل تغييرات البيانات
  useEffect(() => {
    const off = onDataChange(async (evt) => {
      const tone = (ACTION_AR[evt.action] || {}).tone || "info";
      const title = renderTemplate(prefsRef.current.titleTemplate, evt) || `${ACTION_PHRASE[evt.action] || ""} ${evt.entity}`;
      pushToast(title, tone, { kind: "notif" });
      // جرس أطراف السجل فقط (المسؤول عن المهمة ومديره…)، لا لكل الموظفين
      try {
        await notificationsStore.send(eventRecipients(evt, usersRef.current, viewerRef.current), { kind: evt.action, entity: evt.entity, title, body: "", read: false });
      } catch {}
      // توثيق دائم في سجل الأنشطة مع اسم المنفِّذ وما الذي تغيّر بالتحديد (من ← إلى)
      try {
        const rec = evt.record || {};
        const changes = evt.action === "update" && evt.patch ? diffRecords(evt.prev, evt.patch, activityValueLabel) : [];
        activityStore.log({
          actor: viewerRef.current?.name || "",
          action: evt.action,
          entity: evt.entity,
          label: evt.label || recLabelOf(evt.prev),
          entity_id: rec.id || evt.prev?.id || "",
          project: rec.project || evt.prev?.project || "",
          details: changes.length ? { changes } : undefined,
        });
      } catch {}
      maybeSendEmail(evt, title);
    });
    return off;
  }, [pushToast, maybeSendEmail]);


  // إرسال بريد مباشر (إجراء صريح من المستخدم، مثل اعتماد محضر) — يرجع { ok, error }
  const sendEmail = useCallback(async ({ to, subject, body, html, path = "" }) => {
    const p = prefsRef.current;
    const list = [...new Set((to || []).map((e) => String(e || "").trim()).filter((e) => e.includes("@")))];
    if (!list.length) return { ok: false, error: "لا يوجد بريد إلكتروني للمستقبلين." };
    try {
      const r = await postNotify({ to: list, subject, html: html || buildEmailHtml(subject, body || "", systemUrlFrom(p) + path), fromName: (p.senderName || "").trim() || undefined });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: data?.error || "فشل الإرسال." };
      return { ok: true, count: list.length };
    } catch (e) {
      return { ok: false, error: e?.message || "تعذّر الاتصال بخدمة البريد." };
    }
  }, []);

  // إعلان حدث خارج جداول البيانات (إجازة، اعتماد محضر…): توست + جرس + سجل الأنشطة + بريد اختياري للفريق
  // people: أسماء المعنيين بالإعلان؛ audience: "managers" (افتراضي) | "team" | "none"
  const announce = useCallback(async ({ title, tone = "info", entity = "", label = "", action = "update", emailTo = null, emailBody = "", path = "", people = [], audience = "managers" }) => {
    pushToast(title, tone, { kind: "notif", onClick: openBell });
    try {
      await notificationsStore.send(announceRecipients({ people, audience }, usersRef.current, viewerRef.current), { kind: action, entity, title, body: "", read: false });
    } catch {}
    try { activityStore.log({ actor: viewerRef.current?.name || "", action, entity, label: label || title }); } catch {}
    if (emailTo && prefsRef.current.emailEnabled) sendEmail({ to: emailTo, subject: title, body: emailBody || title, path });
  }, [pushToast, sendEmail, openBell]);

  // بريد الاجتماع لحضوره: kind = invite | update | cancel | reminder
  // يُرجع { ok, count, missing, error, skipped }
  const sendMeetingMail = useCallback(async (kind, m, { changes, offset, force } = {}) => {
    const p = prefsRef.current;
    const mm = { ...DEFAULT_MEETING_MAIL, ...(p.meetingMail || {}) };
    const flag = kind === "reminder" ? "reminders" : kind;
    if (!force && (!p.emailEnabled || mm[flag] === false || m?.notify_attendees === false)) return { ok: false, skipped: true };
    let tz;
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
    const { mail, missing } = buildMeetingMail(kind, m, usersRef.current, {
      appUrl: systemUrlFrom(p), tz, changes, offset, includeIcs: mm.includeIcs !== false,
      relative: kind === "reminder" ? relativeStart(m) : undefined,
    });
    if (!mail) return { ok: false, missing, error: "لا يوجد بريد إلكتروني للحضور." };
    let result;
    try {
      const r = await postNotify({ ...mail, fromName: (p.senderName || "").trim() || undefined });
      const data = await r.json().catch(() => ({}));
      result = r.ok ? { ok: true, count: mail.to.length, missing } : { ok: false, missing, error: data?.error || "فشل الإرسال." };
    } catch (e) {
      result = { ok: false, missing, error: e?.message || "تعذّر الاتصال بخدمة البريد." };
    }
    // سجل البريد على الاجتماع نفسه (بلا إشعار إضافي)
    try {
      const entry = { at: new Date().toISOString(), kind, label: kind === "reminder" ? reminderLabel(offset) : "", to: result.ok ? result.count : 0, error: result.ok ? "" : result.error, by: viewerRef.current?.name || "" };
      await meetingsStore.update(m.id, { mail_log: [entry, ...(Array.isArray(m.mail_log) ? m.mail_log : [])].slice(0, 30) }, { action: "update", entity: "" });
    } catch {}
    const what = MEETING_MAIL_KINDS[kind]?.ar || "بريد";
    if (result.ok) pushToast(`✉️ ${what}: أُرسل لـ ${result.count} من الحضور${missing?.length ? ` (بلا بريد: ${missing.join("، ")})` : ""}`, "success");
    else pushToast(`⚠️ ${what}: ${result.error}`, "danger");
    return result;
  }, [pushToast]);

  const unread = items.filter((n) => !n.read).length;

  const markAllRead = useCallback(async () => {
    const un = items.filter((n) => !n.read);
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    for (const n of un) { notificationsStore.update(n.id, { read: true }).catch(() => {}); }
  }, [items]);

  const clearAll = useCallback(async () => {
    const cur = items;
    setItems([]);
    for (const n of cur) { notificationsStore.remove(n.id).catch(() => {}); }
  }, [items]);

  const value = { items, unread, open, setOpen, openBell, reload, markAllRead, clearAll, pushToast, notifyPrefs, saveNotifyPrefs, announce, sendEmail, sendMeetingMail, toastMuted, setToastMuted: setToastMutedPref };

  return (
    <NotifCtx.Provider value={value}>
      {children}
      <ToastStack toasts={toasts} onDismiss={dismissToast} onDismissAll={dismissAllToasts} />
    </NotifCtx.Provider>
  );
}

export function useNotifications() {
  return useContext(NotifCtx) || {
    items: [], unread: 0, open: false, setOpen: () => {}, openBell: () => {}, reload: async () => {},
    toastMuted: false, setToastMuted: () => {},
    markAllRead: async () => {}, clearAll: async () => {}, pushToast: () => {},
    notifyPrefs: DEFAULT_NOTIFY, saveNotifyPrefs: async () => {}, announce: async () => {}, sendEmail: async () => ({ ok: false }),
    sendMeetingMail: async () => ({ ok: false, skipped: true }),
  };
}

function ToastStack({ toasts, onDismiss, onDismissAll }) {
  if (!toasts.length) return null;
  return (
    <div className="toast-stack" dir="rtl" role="status" aria-live="polite">
      {toasts.length > 1 && (
        <button type="button" className="toast-closeall" onClick={onDismissAll}>إغلاق الكل ({toasts.length})</button>
      )}
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast toast-${t.tone}${t.onClick ? " toast-link" : ""}`}
          onClick={() => { if (t.onClick) t.onClick(); onDismiss(t.id); }}
          title={t.onClick ? "اضغط لفتح الإشعارات" : "اضغط للإغلاق"}
        >
          <span className="toast-dot" />
          <span className="toast-msg">{t.message}</span>
          <button type="button" className="toast-x" aria-label="إغلاق" onClick={(e) => { e.stopPropagation(); onDismiss(t.id); }}>×</button>
        </div>
      ))}
    </div>
  );
}
