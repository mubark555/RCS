"use client";

// طبقة الوصول للبيانات: تستخدم Supabase عند توفر المفاتيح،
// وإلا تتحول تلقائياً إلى الحفظ المحلي (localStorage) لتجربة فورية.

import { selectAllRows } from "./selectAll.mjs";
import { isMine } from "./notifyTargets.mjs";
import { supabase, isCloud, FILES_BUCKET } from "./supabase";
import { SEED_TASKS } from "./seed-data";
import { normalizeTask } from "./constants";
import { entryFromFileRow, entriesFromMessage, activityLabel } from "./fileIndexEntries.mjs";
import { formatArchiveCode, confidentialityFor, UNKNOWN_UPLOADER } from "./archiveIndex.mjs";

export { isCloud };

// ---------- توليد المعرّفات ----------
let _counter = 0;
function uid() {
  _counter += 1;
  const rnd = Math.floor(Math.random() * 1e9).toString(36);
  return `${rnd}${_counter.toString(36)}`;
}
function nowISO() {
  return new Date().toISOString();
}

// ================= بيانات أولية =================
// مشروع مستقل أُضيف لاحقاً — يُضاف تلقائياً للقواعد الموجودة أيضاً (انظر ensureQunaif)
const QUNAIF_PROJECT = { name: "مزرعة قنيف", description: "مشروع مزرعة قنيف", logo: "", managers: [], clients: [], members: [], color: "#65a30d", status: "نشط" };

export const SEED_PROJECTS = [
  { name: "سيم برايم", description: "مشاريع سيم برايم الاستثمارية والبنية الرقمية", logo: "", managers: ["لجين"], clients: ["عميل سيم برايم"], members: ["لجين", "أمل", "مبارك"], color: "#e05a50", status: "نشط" },
  { name: "Homera", description: "منصة هوميرا العقارية الرقمية + التطبيق", logo: "", managers: ["لجين"], clients: ["عميل هوميرا"], members: ["لجين", "مبارك", "رائد"], color: "#3f8e7f", status: "نشط" },
  { name: "ZL.Tours", description: "منصة ZL للسياحة والحجوزات الإلكترونية", logo: "", managers: ["وجد"], clients: ["عميل ZL.Tours"], members: ["وجد", "عهود"], color: "#2563eb", status: "نشط" },
  { name: "Jaz chocolate", description: "الهوية والتغليف والتصاميم لعلامة جاز", logo: "", managers: ["وجد"], clients: ["عميل جاز"], members: ["وجد", "أحمد"], color: "#d97706", status: "نشط" },
  { name: "eat plus", description: "منصة eat plus", logo: "", managers: ["أمل"], clients: ["عميل إيت بلس"], members: ["أمل"], color: "#7c3aed", status: "نشط" },
  QUNAIF_PROJECT,
];

export const SEED_USERS = [
  { name: "خالد المطيري", role: "manager", title: "مدير المشاريع", project: "", email: "" },
  { name: "سامي الشبيلي", role: "manager", title: "الرئيس التنفيذي", project: "", email: "" },
  { name: "أمل", role: "member", title: "مدير حسابات", project: "", email: "" },
  { name: "لجين", role: "member", title: "مدير مشروع", project: "", email: "" },
  { name: "وجد", role: "member", title: "مدير مشروع", project: "", email: "" },
  { name: "عهود", role: "member", title: "تطوير (IT)", project: "", email: "" },
  { name: "مبارك", role: "member", title: "تطوير (IT)", project: "", email: "" },
  { name: "رائد", role: "member", title: "مدير المحتوى", project: "", email: "" },
  { name: "أحمد", role: "member", title: "مصمم", project: "", email: "" },
  { name: "عميل سيم برايم", role: "client", title: "عميل", project: "سيم برايم", email: "" },
  { name: "عميل هوميرا", role: "client", title: "عميل", project: "Homera", email: "" },
  { name: "عميل ZL.Tours", role: "client", title: "عميل", project: "ZL.Tours", email: "" },
  { name: "عميل جاز", role: "client", title: "عميل", project: "Jaz chocolate", email: "" },
  { name: "عميل إيت بلس", role: "client", title: "عميل", project: "eat plus", email: "" },
];

export const SEED_KPIS = [
  { name: "إيرادات الوكالة", category: "مالي", unit: "ريال", current: 342000, target: 500000, up: true, project: "", visibility: "private", assignees: ["خالد المطيري"] },
  { name: "عدد العملاء الجدد", category: "نمو", unit: "عميل", current: 14, target: 20, up: true, project: "", visibility: "private", assignees: ["أمل"] },
  { name: "إنجاز المشاريع في الوقت المحدد", category: "تشغيلي", unit: "%", current: 82, target: 90, up: true, project: "", visibility: "private", assignees: ["لجين"] },
  { name: "رضا العملاء (CSAT)", category: "رضا", unit: "%", current: 91, target: 95, up: true, project: "سيم برايم", visibility: "public", assignees: ["لجين", "أمل"] },
  { name: "متابعو حسابات السوشال ميديا", category: "تسويقي", unit: "", current: 198000, target: 250000, up: true, project: "Homera", visibility: "public", assignees: ["رائد", "مبارك"] },
  { name: "معدل تحويل الحملات الإعلانية", category: "تسويقي", unit: "%", current: 3.8, target: 4.5, up: false, project: "ZL.Tours", visibility: "public", assignees: ["وجد"] },
  { name: "المهام المنجزة", category: "تشغيلي", unit: "مهمة", current: 91, target: 120, up: true, project: "Jaz chocolate", visibility: "private", assignees: ["أحمد"] },
  { name: "هامش صافي الربح", category: "مالي", unit: "%", current: 24, target: 30, up: false, project: "", visibility: "private", assignees: ["خالد المطيري"] },
];

// فواتير تُصدرها «فيوليت» إلى «سيم برايم» (المقابل مرتبط بمؤشرات الأداء)
export const SEED_INVOICES = [
  { number: "INV-2026-001", provider: "فيوليت", payer: "سيم برايم", project: "سيم برايم", amount: 85000, currency: "ريال", issue_date: "2026-06-01", due_date: "2026-06-30", status: "مدفوعة", note: "مقابل أداء الربع — بنية رقمية وإدارة مشاريع" },
  { number: "INV-2026-002", provider: "فيوليت", payer: "سيم برايم", project: "Homera", amount: 62000, currency: "ريال", issue_date: "2026-06-15", due_date: "2026-07-15", status: "مُرسلة", note: "حملات تسويقية وتطوير صفحة الهبوط" },
  { number: "INV-2026-003", provider: "فيوليت", payer: "سيم برايم", project: "ZL.Tours", amount: 74000, currency: "ريال", issue_date: "2026-06-20", due_date: "2026-07-05", status: "مُرسلة", note: "تطوير المنصة والحملات الإعلانية" },
  { number: "INV-2026-004", provider: "فيوليت", payer: "سيم برايم", project: "Jaz chocolate", amount: 48000, currency: "ريال", issue_date: "2026-07-01", due_date: "2026-07-31", status: "مُرسلة", note: "الهوية والتغليف والأعمال الفنية" },
  { number: "INV-2026-005", provider: "فيوليت", payer: "سيم برايم", project: "eat plus", amount: 33000, currency: "ريال", issue_date: "2026-07-05", due_date: "2026-08-05", status: "مسودة", note: "الاستراتيجية والخطة التسويقية" },
];

// مدفوعات «سيم برايم» مقابل الفواتير (تُربط بالفاتورة عبر رقمها في التعبئة الأولية)
export const SEED_PAYMENTS = [
  { invoice_number: "INV-2026-001", amount: 85000, date: "2026-06-28", method: "تحويل بنكي", note: "سداد كامل" },
  { invoice_number: "INV-2026-002", amount: 30000, date: "2026-07-02", method: "تحويل بنكي", note: "دفعة أولى" },
];

// ================= الوضع المحلي (localStorage) =================
const LS_KEYS = {
  tasks: "sp_tasks",
  meetings: "sp_meetings",
  files: "sp_files",
  projects: "sp_projects",
  users: "sp_users",
  kpis: "sp_kpis",
  comments: "sp_task_comments",
  chat: "sp_chat_messages",
  notifications: "sp_notifications",
  invoices: "sp_invoices",
  payments: "sp_payments",
  activity: "sp_activity",
  fileIndex: "sp_file_index",
  archiveCounters: "sp_archive_counters",
  seeded: "sp_seeded_v1",
  seededPU: "sp_seeded_pu_v1",
  seededKpi: "sp_seeded_kpi_v1",
  seededFin: "sp_seeded_fin_v1",
  seededQunaif: "sp_seeded_qunaif_v1",
  trackerV2: "sp_tracker_v2",
};

// مشاريع ملف Master Tracker المحدّث: مهامها تُستبدل بالنسخة الجديدة
const TRACKER_V2_PROJECTS = ["Jaz chocolate", "eat plus", QUNAIF_PROJECT.name];

function lsRead(key, fallback) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function lsWrite(key, value) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(key, JSON.stringify(value));
}

function ensureSeeded() {
  if (typeof window === "undefined") return;
  if (!window.localStorage.getItem(LS_KEYS.seeded)) {
    const tasks = SEED_TASKS.map((t, i) => ({ id: uid(), order_index: i, created_at: nowISO(), ...t }));
    lsWrite(LS_KEYS.tasks, tasks);
    lsWrite(LS_KEYS.meetings, []);
    lsWrite(LS_KEYS.files, []);
    window.localStorage.setItem(LS_KEYS.seeded, "1");
  }
  if (!window.localStorage.getItem(LS_KEYS.seededPU)) {
    lsWrite(LS_KEYS.projects, SEED_PROJECTS.map((p, i) => ({ id: uid(), order_index: i, created_at: nowISO(), ...p })));
    lsWrite(LS_KEYS.users, SEED_USERS.map((u, i) => ({ id: uid(), order_index: i, created_at: nowISO(), ...u })));
    window.localStorage.setItem(LS_KEYS.seededPU, "1");
  }
  if (!window.localStorage.getItem(LS_KEYS.seededKpi)) {
    lsWrite(LS_KEYS.kpis, SEED_KPIS.map((k, i) => ({ id: uid(), order_index: i, created_at: nowISO(), ...k })));
    window.localStorage.setItem(LS_KEYS.seededKpi, "1");
  }
  if (!window.localStorage.getItem(LS_KEYS.seededFin)) {
    const invoices = SEED_INVOICES.map((v, i) => ({ id: uid(), order_index: i, created_at: nowISO(), ...v }));
    lsWrite(LS_KEYS.invoices, invoices);
    // اربط المدفوعات بالفواتير عبر رقم الفاتورة
    const byNum = Object.fromEntries(invoices.map((v) => [v.number, v.id]));
    lsWrite(LS_KEYS.payments, SEED_PAYMENTS.map((p) => {
      const { invoice_number, ...rest } = p;
      return { id: uid(), created_at: nowISO(), invoice_id: byNum[invoice_number] || "", ...rest };
    }));
    if (!lsRead(LS_KEYS.activity, null)) lsWrite(LS_KEYS.activity, []);
    window.localStorage.setItem(LS_KEYS.seededFin, "1");
  }
  // مزرعة قنيف: أضِفها لمن لديه بيانات محلية سابقة
  if (!window.localStorage.getItem(LS_KEYS.seededQunaif)) {
    const projs = lsRead(LS_KEYS.projects, []);
    if (!projs.some((p) => p.name === QUNAIF_PROJECT.name)) {
      projs.push({ id: uid(), order_index: projs.length, created_at: nowISO(), ...QUNAIF_PROJECT });
      lsWrite(LS_KEYS.projects, projs);
    }
    window.localStorage.setItem(LS_KEYS.seededQunaif, "1");
  }
  // ترقية البيانات المحلية الموجودة إلى مهام Master Tracker المحدّثة
  if (!window.localStorage.getItem(LS_KEYS.trackerV2)) {
    const isTracker = (t) => TRACKER_V2_PROJECTS.includes(t.project);
    const kept = lsRead(LS_KEYS.tasks, []).filter((t) => !isTracker(t));
    const fresh = SEED_TASKS.filter(isTracker).map((t) => ({ id: uid(), created_at: nowISO(), ...t }));
    lsWrite(LS_KEYS.tasks, [...kept, ...fresh].map((t, i) => ({ ...t, order_index: i })));
    window.localStorage.setItem(LS_KEYS.trackerV2, "1");
  }
}

// إضافة مزرعة قنيف لقاعدة البيانات السحابية الموجودة (مرة واحدة، إن لم تكن موجودة)
let _qunaifTried = false;
export async function ensureQunaif() {
  if (!isCloud || _qunaifTried) return;
  _qunaifTried = true;
  try {
    // مرة واحدة فقط — حتى لا يعود المشروع إن حذفه المدير لاحقاً
    if (await appSettings.get("seeded_qunaif")) return;
    const { data, error } = await supabase.from("projects").select("id").eq("name", QUNAIF_PROJECT.name).limit(1);
    if (error) return;
    if (!data || !data.length) await projectsStore.create({ order_index: 99, ...QUNAIF_PROJECT });
    await appSettings.set("seeded_qunaif", true);
  } catch {}
}

// عمود غير موجود بعد في قاعدة البيانات (قبل تشغيل ملف الترحيل)؟
// نحذفه من الطلب ونعيد المحاولة بدل فشل الحفظ بالكامل.
function missingColumn(error) {
  const msg = `${error?.message || ""}`;
  const m = msg.match(/Could not find the '([^']+)' column/) || msg.match(/column "?([\w]+)"? of relation .* does not exist/);
  return m ? m[1] : null;
}
async function withColumnFallback(rec, run) {
  let body = { ...rec };
  for (let i = 0; i < 12; i++) {
    const res = await run(body);
    const col = res.error && missingColumn(res.error);
    if (!col || !(col in body)) return res;
    console.warn(`عمود ${col} غير موجود في قاعدة البيانات — شغّل ملف الترحيل`);
    const { [col]: _drop, ...rest } = body;
    body = rest;
  }
  return run(body);
}

// مولّد CRUD عام للوضع المحلي
function localCrud(key) {
  return {
    all() {
      ensureSeeded();
      return lsRead(key, []);
    },
    add(rec) {
      ensureSeeded();
      const list = lsRead(key, []);
      const r = { id: uid(), created_at: nowISO(), ...rec };
      list.push(r);
      lsWrite(key, list);
      return r;
    },
    patch(id, patch) {
      const list = lsRead(key, []);
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) return null;
      list[i] = { ...list[i], ...patch };
      lsWrite(key, list);
      return list[i];
    },
    del(id) {
      lsWrite(key, lsRead(key, []).filter((x) => x.id !== id));
    },
  };
}

// ================= ناقل أحداث البيانات (للإشعارات) =================
// يشترك فيه مزوّد الإشعارات ليعرف بكل إضافة/تعديل/حذف عبر النظام.
const _dataListeners = new Set();
export function onDataChange(fn) {
  _dataListeners.add(fn);
  return () => _dataListeners.delete(fn);
}
function emitChange(evt) {
  _dataListeners.forEach((fn) => {
    try { fn(evt); } catch {}
  });
}
// اسم قابل للعرض للسجل (اسم مشروع/مستخدم/مهمة…)
function recLabel(rec) {
  if (!rec) return "";
  if (rec.invoice_id && rec.amount != null) return `${Number(rec.amount).toLocaleString("en-US")} ريال${rec.note ? ` — ${rec.note}` : ""}`; // دفعة سداد
  if (rec.number) return `${rec.number}${rec.status ? ` (${rec.status})` : ""}`; // فاتورة
  return rec.name || rec.title || rec.task || rec.activity || "";
}

// مولّد store يجمع Supabase + المحلي
// entity: اسم الكيان بالعربية للإشعارات ('' = لا إشعارات لهذا الجدول)
function makeStore(table, lsKey, orderCol = "created_at", asc = true, entity = "", normalize = null) {
  const local = localCrud(lsKey);
  const norm = (list) => (normalize ? list.map(normalize) : list);
  const notify = (action, record, ent = entity, extra = {}) => {
    if (ent) emitChange({ entity: ent, action, record, label: recLabel(record), table, ...extra });
  };
  // السجل قبل التعديل/الحذف — لتوثيق «ما الذي تغيّر» في سجل الأنشطة (لا يُفشل العملية أبداً)
  const getPrev = async (id) => {
    if (!entity) return null;
    try {
      if (isCloud) {
        const { data } = await supabase.from(table).select("*").eq("id", id).maybeSingle();
        return data || null;
      }
      return local.all().find((x) => x.id === id) || null;
    } catch {
      return null;
    }
  };
  return {
    async list() {
      if (isCloud) {
        const { data, error } = await supabase.from(table).select("*").order(orderCol, { ascending: asc });
        if (error) throw error;
        return norm(data || []);
      }
      return norm(local.all());
    },
    async create(rec) {
      let out;
      if (isCloud) {
        const { data, error } = await withColumnFallback(rec, (body) => supabase.from(table).insert([body]).select().single());
        if (error) throw error;
        out = data;
      } else {
        out = local.add(rec);
      }
      out = out && normalize ? normalize(out) : out;
      notify("create", out || rec);
      return out;
    },
    // إضافة عدة سجلات دفعة واحدة (مثل مواعيد اجتماع متكرر) — بدون إشعار لكل سجل
    async createMany(recs) {
      if (!recs?.length) return [];
      let out;
      if (isCloud) {
        // نفس الأعمدة لكل السجلات: أي عمود ناقص يُكتشف على أول سجل ويُحذف من الجميع
        const { data, error } = await withColumnFallback(recs[0], (body) => {
          const allowed = Object.keys(body);
          return supabase.from(table).insert(recs.map((r) => Object.fromEntries(allowed.filter((k) => k in r).map((k) => [k, r[k]])))).select();
        });
        if (error) throw error;
        out = data || [];
      } else {
        out = recs.map((r) => local.add(r));
      }
      return normalize ? out.map(normalize) : out;
    },
    // meta (اختياري): { action, entity } لوصف الإجراء بدقة في السجل والإشعارات (مثل: اعتماد)
    async update(id, patch, meta) {
      let out;
      const prev = await getPrev(id);
      if (isCloud) {
        const { data, error } = await withColumnFallback(patch, (body) => supabase.from(table).update(body).eq("id", id).select().single());
        if (error) throw error;
        out = data;
      } else {
        out = local.patch(id, patch);
      }
      out = out && normalize ? normalize(out) : out;
      notify(meta?.action || "update", out || patch, meta && "entity" in meta ? meta.entity : entity, { prev, patch }); // entity: "" = بلا إشعار
      return out;
    },
    async remove(id) {
      const prev = await getPrev(id);
      if (isCloud) {
        const { error } = await supabase.from(table).delete().eq("id", id);
        if (error) throw error;
      } else {
        local.del(id);
      }
      notify("delete", prev || { id }, entity, { prev });
      return;
    },
  };
}

// تعبئة قاعدة البيانات السحابية بالبيانات الأولية عند أول اتصال (إن كانت فارغة)
let _cloudSeedTried = false;
export async function ensureCloudSeeded() {
  if (!isCloud || _cloudSeedTried) return;
  _cloudSeedTried = true;
  try {
    const { data, error } = await supabase.from("users").select("id").limit(1);
    if (error) throw error;
    if (data && data.length) return; // يوجد بيانات — لا تعِد التعبئة

    await supabase.from("projects").insert(SEED_PROJECTS.map((p, i) => ({ order_index: i, ...p })));
    await supabase.from("users").insert(SEED_USERS.map((u, i) => ({ order_index: i, ...u })));
    await supabase.from("kpis").insert(SEED_KPIS.map((k, i) => ({ order_index: i, ...k })));
    await supabase.from("tasks").insert(
      SEED_TASKS.map((t, i) => ({ order_index: i, ...t, due_date: t.due_date || null }))
    );
    // المالية: أدرِج الفواتير ثم اربط مدفوعاتها بمعرّفاتها الفعلية
    try {
      const { data: invRows } = await supabase
        .from("invoices")
        .insert(SEED_INVOICES.map((v, i) => ({ order_index: i, ...v })))
        .select();
      const byNum = Object.fromEntries((invRows || []).map((v) => [v.number, v.id]));
      const pays = SEED_PAYMENTS
        .map((p) => { const { invoice_number, ...rest } = p; return { invoice_id: byNum[invoice_number], ...rest }; })
        .filter((p) => p.invoice_id);
      if (pays.length) await supabase.from("payments").insert(pays);
    } catch {}
  } catch (e) {
    _cloudSeedTried = false; // اسمح بإعادة المحاولة لاحقاً
    console.error("cloud seed failed:", e?.message || e);
  }
}

const _tasksBase = makeStore("tasks", LS_KEYS.tasks, "order_index", true, "مهمة", normalizeTask);
export const tasksStore = {
  ..._tasksBase,
  async remove(id) {
    await _tasksBase.remove(id);
    // في السحابي تُحذف الملاحظات تلقائياً (on delete cascade)؛ محلياً ننظّفها يدوياً
    if (!isCloud) lsWrite(LS_KEYS.comments, lsRead(LS_KEYS.comments, []).filter((c) => c.task_id !== id));
  },
};
export const meetingsStore = makeStore("meetings", LS_KEYS.meetings, "start_at", true, "اجتماع");
export const projectsStore = makeStore("projects", LS_KEYS.projects, "order_index", true, "مشروع");
export const usersStore = makeStore("users", LS_KEYS.users, "order_index", true, "مستخدم");
export const kpisStore = makeStore("kpis", LS_KEYS.kpis, "created_at", true, "مستهدف");
export const invoicesStore = makeStore("invoices", LS_KEYS.invoices, "issue_date", false, "فاتورة");
export const paymentsStore = makeStore("payments", LS_KEYS.payments, "date", false, "دفعة");
// جدول الإشعارات نفسه — بلا كيان حتى لا يولّد إشعاراً عن الإشعار
// الإشعارات: صف لكل مستلم (recipient = معرّف المستخدم) حتى لا تختلط إشعارات الموظفين
const _notifBase = makeStore("notifications", LS_KEYS.notifications, "created_at", false);
let _notifNoRecipient = false; // قاعدة لم يُشغَّل عليها ترحيل 2026-10-notif-recipient.sql
const noRecipientCol = (e) => e?.code === "42703" || /recipient/.test(`${e?.message || ""}`);
export const notificationsStore = {
  ..._notifBase,
  // إشعارات هذا المستخدم فقط (القديمة بلا مستلم تظهر للمدراء فقط)
  async listFor(viewer, limit = 50) {
    if (!viewer) return [];
    if (isCloud && !_notifNoRecipient) {
      const cond = viewer.role === "manager" ? `recipient.eq.${viewer.id},recipient.is.null` : `recipient.eq.${viewer.id}`;
      const { data, error } = await supabase.from("notifications").select("*").or(cond).order("created_at", { ascending: false }).limit(limit);
      if (!error) return data || [];
      if (!noRecipientCol(error)) throw error;
      _notifNoRecipient = true;
    }
    return (await _notifBase.list()).filter((n) => isMine(n, viewer))
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)).slice(0, limit);
  },
  // يرسل نفس الإشعار لعدة مستلمين؛ يرجع الصفوف المُنشأة
  async send(recipientIds, rec) {
    const ids = [...new Set((recipientIds || []).filter(Boolean))];
    if (!ids.length) return [];
    const rows = ids.map((recipient) => ({ ...rec, recipient }));
    if (isCloud) {
      if (!_notifNoRecipient) {
        const { data, error } = await supabase.from("notifications").insert(rows).select();
        if (!error) return data || [];
        if (!noRecipientCol(error)) throw error;
        _notifNoRecipient = true;
        console.warn("عمود recipient غير موجود في notifications — شغّل supabase/migrations/2026-10-notif-recipient.sql");
      }
      // بدون الترحيل: صف واحد بلا مستلم (يظهر للمدراء فقط) بدل نشره للجميع
      const { data, error } = await supabase.from("notifications").insert([rec]).select();
      if (error) throw error;
      return data || [];
    }
    return Promise.all(rows.map((r) => _notifBase.create(r)));
  },
};

// ================= سجل الأنشطة (يوثّق كل تغييرات النظام بشكل دائم) =================
// بخلاف الإشعارات، لا يُمسح من واجهة المستخدم — يبقى كسجلّ مرجعي.
export const activityStore = {
  async list(limit = 100) {
    if (isCloud) {
      const { data, error } = await supabase.from("activity").select("*").order("created_at", { ascending: false }).limit(limit);
      if (error) throw error;
      return data || [];
    }
    ensureSeeded();
    return lsRead(LS_KEYS.activity, []).slice(0, limit);
  },
  // الأنشطة ضمن فترة زمنية (لصفحة السجل: يوم محدد أو آخر N يوم)
  async listRange({ from, to, limit = 5000 } = {}) {
    if (isCloud) {
      let q = supabase.from("activity").select("*").order("created_at", { ascending: false }).limit(limit);
      if (from) q = q.gte("created_at", new Date(from).toISOString());
      if (to) q = q.lt("created_at", new Date(to).toISOString());
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    }
    ensureSeeded();
    const f = from ? new Date(from).toISOString() : "", t = to ? new Date(to).toISOString() : "";
    return lsRead(LS_KEYS.activity, []).filter((a) => (!f || a.created_at >= f) && (!t || a.created_at < t));
  },
  // entity_id / project / details اختيارية (التفاصيل: { changes: [{field,label,from,to}] })
  async log({ actor, action, entity, label, entity_id, project, details }) {
    const rec = { actor: actor || "", action: action || "update", entity: entity || "", label: label || "" };
    const extra = {
      ...(entity_id ? { entity_id: String(entity_id) } : {}),
      ...(project ? { project: String(project) } : {}),
      ...(details && Object.keys(details).length ? { details } : {}),
    };
    if (isCloud) {
      try {
        // الأعمدة الإضافية تتطلب ترقية 2026-11-activity.sql — بدونها نحفظ الأساسي فقط
        let { data, error } = await supabase.from("activity").insert([{ ...rec, ...extra }]).select().single();
        if (error && Object.keys(extra).length) ({ data, error } = await supabase.from("activity").insert([rec]).select().single());
        if (error) throw error;
        return data;
      } catch { return null; }
    }
    ensureSeeded();
    const list = lsRead(LS_KEYS.activity, []);
    const r = { id: uid(), created_at: nowISO(), ...rec, ...extra };
    list.unshift(r);
    lsWrite(LS_KEYS.activity, list.slice(0, 2000));
    return r;
  },
};

// ================= إعدادات النظام (مفتاح/قيمة) — مشتركة سحابياً =================
export const appSettings = {
  async get(key) {
    const lsKey = `sp_settings_${key}`;
    if (isCloud) {
      // نحاول القراءة من السحابة؛ إن لم يوجد الجدول (app_settings) أو فشل
      // الاتصال، نرجع للنسخة المحلية بدل فقدان الإعدادات عند كل دخول.
      try {
        const { data, error } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
        if (!error && data?.value != null) return data.value;
      } catch {}
      return lsRead(lsKey, null);
    }
    return lsRead(lsKey, null);
  },
  async set(key, value) {
    const lsKey = `sp_settings_${key}`;
    // نحفظ محلياً دائماً كنسخة احتياطية تضمن بقاء الإعدادات حتى لو تعذّر
    // الحفظ السحابي (مثلاً عندما لا يكون جدول app_settings موجوداً بعد).
    lsWrite(lsKey, value);
    if (isCloud) {
      try {
        const { error } = await supabase.from("app_settings").upsert({ key, value, updated_at: nowISO() });
        if (error) throw error;
      } catch {
        // نتجاهل الفشل السحابي؛ النسخة المحلية محفوظة بالفعل أعلاه.
      }
    }
    return value;
  },
};

// ================= المستخدم الحالي (لمن رفع الملف) =================
// تضبطه RoleProvider عند تغيّر المستخدم. في الوضع السحابي هوية الرافع في الفهرس
// تُؤخذ من جلسة الدخول داخل قاعدة البيانات، وهذا فقط لعمود files.uploaded_by والسجل.
let _actor = null;
export function setStoreActor(u) {
  _actor = u ? { name: u.name || "", email: u.email || "", role: u.role || "" } : null;
}
const actorName = () => _actor?.name || "";

// ================= فهرس الأرشيف (file_index) =================
// كل ملف يُرفع يُسجَّل برقم أرشفة ثابت يتولّد داخل قاعدة البيانات (file_index_upsert).
// الفهرسة لا تُفشل الرفع أبداً: أي خطأ يُسجَّل في الـ console فقط.
let _indexWarned = false;
function warnIndex(e) {
  if (_indexWarned) return;
  _indexWarned = true;
  const msg = e?.message || String(e);
  console.warn(/file_index|function .* does not exist|schema cache/i.test(msg)
    ? "فهرس الأرشيف غير مفعّل بعد — شغّل supabase/migrations/2026-11-28-file-index.sql"
    : `تعذّر تسجيل الملف في فهرس الأرشيف: ${msg}`);
}

function localIndexUpsert(entry) {
  const list = lsRead(LS_KEYS.fileIndex, []);
  const i = list.findIndex((x) => x.source === entry.source && x.source_ref === entry.source_ref);
  const now = nowISO();
  if (i >= 0) {
    const old = list[i];
    const known = old.uploaded_by_name && old.uploaded_by_name !== UNKNOWN_UPLOADER;
    const next = { ...old, ...entry, id: old.id, archive_code: old.archive_code, created_at: old.created_at, updated_at: now,
      ...(known ? { uploaded_by_name: old.uploaded_by_name, uploaded_by_email: old.uploaded_by_email, uploaded_by_role: old.uploaded_by_role, uploaded_at: old.uploaded_at } : {}),
      ...(old.category_manual ? { category: old.category, category_manual: true } : {}),
      title: old.title || "" }; // الاسم الواضح لا يتغير إلا من setTitle
    if (next.status === "deleted" && old.status !== "deleted") { next.deleted_at = now; next.deleted_by = actorName(); }
    next.confidentiality = confidentialityFor(next);
    list[i] = next;
    lsWrite(LS_KEYS.fileIndex, list);
    return { ...next, _inserted: false };
  }
  const at = entry.uploaded_at || now;
  const year = Number(new Date(at).toLocaleString("en-US", { timeZone: "Asia/Riyadh", year: "numeric" })) || new Date(at).getFullYear();
  const counters = lsRead(LS_KEYS.archiveCounters, {});
  counters[year] = (counters[year] || 0) + 1;
  lsWrite(LS_KEYS.archiveCounters, counters);
  const overrides = lsRead("sp_settings_archive_codes", null)?.projects || {};
  const row = {
    id: uid(), ext: "", mime: "", size: 0, storage: "supabase", storage_path: "", drive_file_id: "", drive_path: "", url: "",
    project: "", category: "", task_id: "", task_title: "", checksum: "", note: "", deleted_by: "", deleted_at: null,
    ...entry,
    archive_code: formatArchiveCode({ ...entry, year, seq: counters[year], overrides }),
    uploaded_by_name: _actor?.name || entry.uploaded_by_name || "",
    uploaded_by_email: _actor?.email || entry.uploaded_by_email || "",
    uploaded_by_role: _actor?.role || entry.uploaded_by_role || "",
    uploaded_at: at, status: entry.status || "active", created_at: now, updated_at: now,
  };
  if (!row.ext && row.name.includes(".")) row.ext = row.name.split(".").pop().toLowerCase().slice(0, 10);
  if (row.status === "deleted") { row.deleted_at = now; row.deleted_by = actorName(); }
  row.confidentiality = confidentialityFor(row);
  list.unshift(row);
  lsWrite(LS_KEYS.fileIndex, list);
  return { ...row, _inserted: true };
}

const selectAll = (table, orderCol) => selectAllRows(supabase, table, orderCol);

export const fileIndexStore = {
  async list() {
    if (isCloud) return selectAll("file_index", "uploaded_at");
    return lsRead(LS_KEYS.fileIndex, []);
  },

  // العدد الحقيقي في قاعدة البيانات (للتحقق من أن الواجهة حمّلت كل الصفوف)
  async count() {
    if (!isCloud) return lsRead(LS_KEYS.fileIndex, []).length;
    const { count, error } = await supabase.from("file_index").select("id", { count: "exact", head: true });
    if (error) throw error;
    return count || 0;
  },

  // الاسم الواضح لملف (لا يغيّر اسمه في Drive ولا رقم الأرشفة)
  async setTitle(id, title) {
    const t = String(title || "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (isCloud) {
      const { data, error } = await supabase.rpc("file_index_set_title", { p_id: String(id), p_title: t });
      if (error) throw error;
      return data;
    }
    const list = lsRead(LS_KEYS.fileIndex, []);
    const i = list.findIndex((r) => String(r.id) === String(id));
    if (i < 0) throw new Error("الملف غير موجود في الفهرس");
    list[i] = { ...list[i], title: t, updated_at: new Date().toISOString() };
    lsWrite(LS_KEYS.fileIndex, list);
    return { id, title: t, archive_code: list[i].archive_code };
  },

  // تعديل جماعي للتصنيف (رقم الأرشفة لا يتغير، والمزامنة لا تعيد التصنيف لاحقاً)
  async setCategory(ids, category) {
    if (isCloud) {
      const { data, error } = await supabase.rpc("file_index_set_category", { p_ids: ids.map(String), p_category: category });
      if (error) throw error;
      return data || { updated: 0, skipped: 0 };
    }
    const set = new Set(ids.map(String));
    let updated = 0;
    const list = lsRead(LS_KEYS.fileIndex, []).map((r) => {
      if (!set.has(String(r.id))) return r;
      updated++;
      const conf = r.source === "finance" || ["مالية", "فواتير"].includes(category) ? "finance" : r.confidentiality;
      return { ...r, category, category_manual: true, confidentiality: conf, updated_at: new Date().toISOString() };
    });
    lsWrite(LS_KEYS.fileIndex, list);
    return { updated, skipped: 0 };
  },

  // تسجيل/تحديث صف (آمن للتكرار على source + source_ref). يرجع الصف أو null عند الفشل.
  async upsert(entry, { log = true } = {}) {
    let row = null;
    try {
      if (isCloud) {
        const { data, error } = await supabase.rpc("file_index_upsert", { p: entry });
        if (error) throw error;
        row = data;
      } else {
        row = localIndexUpsert(entry);
      }
    } catch (e) {
      warnIndex(e);
      return null;
    }
    if (log && row) {
      const deleted = entry.status === "deleted";
      if (deleted || row._inserted) {
        activityStore.log({
          actor: actorName(), action: deleted ? "delete" : "create", entity: "ملف",
          label: activityLabel(row), entity_id: row.id, project: row.project || "",
        });
      }
    }
    return row;
  },

  async upsertMany(entries, opt) {
    const out = [];
    for (const e of entries || []) out.push(await this.upsert(e, opt));
    return out;
  },

  // صف واحد بالمعرّف (للرابط الدائم /archive?file=<id>) — RLS تُرجع null لمن لا يملك صلاحية
  async get(id) {
    if (isCloud) {
      const { data, error } = await supabase.from("file_index").select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data || null;
    }
    return lsRead(LS_KEYS.fileIndex, []).find((x) => x.id === id) || null;
  },

  // رابط فتح الملف: موقّع مؤقت (10 دقائق) لملفات التخزين، ورابط Drive أو الرابط الخارجي كما هو
  async openUrl(row) {
    if (!row) throw new Error("الملف غير موجود.");
    if (row.storage === "external") return row.url;
    if (row.storage === "drive") return row.url || (row.drive_file_id ? `https://drive.google.com/file/d/${row.drive_file_id}/view` : "");
    if (isCloud) {
      if (!row.storage_path) throw new Error("لا يوجد مسار تخزين لهذا الملف.");
      const { data, error } = await supabase.storage.from(FILES_BUCKET).createSignedUrl(row.storage_path, 10 * 60);
      if (error) throw new Error(/not found|Object not found/i.test(error.message) ? "الملف غير موجود في التخزين (ربما حُذف)." : error.message);
      return data.signedUrl;
    }
    // محلياً: الملف محفوظ كـ data URL في سجله الأصلي
    if (["task_comment", "chat"].includes(row.source)) {
      const [mid, idx] = String(row.source_ref).split("#");
      const msg = [...lsRead(LS_KEYS.comments, []), ...lsRead(LS_KEYS.chat, [])].find((m) => m.id === mid);
      return msg?.attachments?.[Number(idx)]?.data_url || "";
    }
    const f = lsRead(LS_KEYS.files, []).find((x) => x.id === row.source_ref);
    return f?.data_url || f?.url || "";
  },
};

// سياق مرفقات الرسائل: المشروع والمهمة (لشات المهمة)، أو المشروع (لقناة المشروع)
async function messageContext(source, { task_id, channel }) {
  try {
    if (source === "task_comment" && task_id) {
      const t = isCloud
        ? (await supabase.from("tasks").select("id,task,project").eq("id", task_id).maybeSingle()).data
        : lsRead(LS_KEYS.tasks, []).find((x) => x.id === task_id);
      return { project: t?.project || "", task_id: String(task_id), task_title: t?.task || "", channelLabel: "شات المهمة" };
    }
    const ch = String(channel || "");
    if (ch.startsWith("project:")) {
      const pid = ch.slice(8);
      const p = isCloud
        ? (await supabase.from("projects").select("id,name").eq("id", pid).maybeSingle()).data
        : lsRead(LS_KEYS.projects, []).find((x) => x.id === pid);
      return { project: p?.name || "", channelLabel: `محادثة المشروع${p?.name ? `: ${p.name}` : ""}` };
    }
    return { project: "", channelLabel: ch === "general" ? "المحادثة العامة" : ch };
  } catch {
    return {};
  }
}

async function indexMessage(source, msg, where, status) {
  if (!msg?.attachments?.length) return;
  const ctx = await messageContext(source, where);
  await fileIndexStore.upsertMany(entriesFromMessage(source, msg, { ...ctx, status }));
}

// ================= الأرشيف / الملفات (رفع + روابط) =================
export const filesStore = {
  async list() {
    if (isCloud) return selectAll("files", "created_at");
    ensureSeeded();
    return lsRead(LS_KEYS.files, []);
  },

  // رفع ملف فعلي
  async upload(file, meta) {
    if (isCloud) {
      const safe = file.name.replace(/[^\w.\-]+/g, "_");
      const path = `${uid()}_${safe}`;
      const up = await supabase.storage.from(FILES_BUCKET).upload(path, file, { upsert: false });
      if (up.error) throw up.error;
      const rec = { kind: "file", name: file.name, path, size: file.size, mime: file.type || "", project: meta.project || "", category: meta.category || "", note: meta.note || "", ...(meta.task_id ? { task_id: meta.task_id } : {}), ...(meta.ref ? { ref: meta.ref } : {}), uploaded_by: actorName(), uploaded_by_email: _actor?.email || "" };
      const { data, error } = await withColumnFallback(rec, (body) => supabase.from("files").insert([body]).select().single());
      if (error) throw error;
      await fileIndexStore.upsert(entryFromFileRow(data, { taskTitle: meta.task_title }));
      return data;
    }
    ensureSeeded();
    const dataUrl = await fileToDataUrl(file);
    const list = lsRead(LS_KEYS.files, []);
    const rec = { id: uid(), kind: "file", created_at: nowISO(), name: file.name, size: file.size, mime: file.type || "", project: meta.project || "", category: meta.category || "", note: meta.note || "", task_id: meta.task_id || "", ref: meta.ref || "", uploaded_by: actorName(), uploaded_by_email: _actor?.email || "", data_url: dataUrl };
    list.unshift(rec);
    lsWrite(LS_KEYS.files, list);
    await fileIndexStore.upsert(entryFromFileRow(rec, { taskTitle: meta.task_title }));
    return rec;
  },

  // إضافة رابط (محضر اجتماع، تسجيل، مستند خارجي…)
  async addLink({ name, url, project, category, note }) {
    const rec = { kind: "link", name: name || url, url, project: project || "", category: category || "رابط", note: note || "", uploaded_by: actorName(), uploaded_by_email: _actor?.email || "" };
    if (isCloud) {
      const { data, error } = await withColumnFallback(rec, (body) => supabase.from("files").insert([body]).select().single());
      if (error) throw error;
      // الفهرس: يسجّله الخادم بعد الرفع + trigger جدول files (صفوف Drive لا يكتبها المتصفح)
      return data;
    }
    ensureSeeded();
    const list = lsRead(LS_KEYS.files, []);
    const r = { id: uid(), created_at: nowISO(), ...rec };
    list.unshift(r);
    lsWrite(LS_KEYS.files, list);
    await fileIndexStore.upsert(entryFromFileRow(r));
    return r;
  },

  // ملف رُفع إلى Google Drive من صفحة الفهرس (يظهر في صفحة المشروع، ويُفهرس كصف Drive واحد)
  async addDrive({ name, url, drive_file_id, size, mime, project, category, note }) {
    const rec = { kind: "drive", name, path: `drive:${drive_file_id}`, url: url || "", size: size || 0, mime: mime || "", project: project || "", category: category || "", note: note || "", uploaded_by: actorName(), uploaded_by_email: _actor?.email || "" };
    if (isCloud) {
      const { data, error } = await withColumnFallback(rec, (body) => supabase.from("files").insert([body]).select().single());
      if (error) throw error;
      // الفهرس: يسجّله الخادم بعد الرفع + trigger جدول files (صفوف Drive لا يكتبها المتصفح)
      return data;
    }
    ensureSeeded();
    const list = lsRead(LS_KEYS.files, []);
    const r = { id: uid(), created_at: nowISO(), ...rec };
    list.unshift(r);
    lsWrite(LS_KEYS.files, list);
    await fileIndexStore.upsert(entryFromFileRow(r));
    return r;
  },

  async getUrl(rec) {
    if (rec.kind === "link" || rec.kind === "drive") return rec.url;
    if (isCloud) {
      const { data, error } = await supabase.storage.from(FILES_BUCKET).createSignedUrl(rec.path, 60 * 60);
      if (error) throw error;
      return data.signedUrl;
    }
    return rec.data_url;
  },

  async remove(rec) {
    if (isCloud) {
      if (rec.kind !== "link" && rec.kind !== "drive" && rec.path) await supabase.storage.from(FILES_BUCKET).remove([rec.path]);
      const { error } = await supabase.from("files").delete().eq("id", rec.id);
      if (error) throw error;
      await fileIndexStore.upsert(entryFromFileRow(rec, { status: "deleted" }));
      return;
    }
    lsWrite(LS_KEYS.files, lsRead(LS_KEYS.files, []).filter((x) => x.id !== rec.id));
    await fileIndexStore.upsert(entryFromFileRow(rec, { status: "deleted" }));
  },
};

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ================= شات الملاحظات تحت كل مهمة (رسائل + مرفقات) =================
// حد حجم المرفق: محلياً صغير لأن localStorage محدود (~5MB للموقع كامل)
export const COMMENT_MAX_BYTES = isCloud ? 25 * 1024 * 1024 : 1.5 * 1024 * 1024;

// رفع مرفقات الرسائل (سحابياً إلى bucket الأرشيف، ومحلياً كـ data URL)
async function uploadAttachments(files, folder) {
  const attachments = [];
  for (const file of files || []) {
    if (file.size > COMMENT_MAX_BYTES) throw new Error(`الملف "${file.name}" أكبر من الحد المسموح`);
    if (isCloud) {
      const safe = file.name.replace(/[^\w.\-]+/g, "_");
      const path = `${folder}/${uid()}_${safe}`;
      const up = await supabase.storage.from(FILES_BUCKET).upload(path, file, { upsert: false });
      if (up.error) throw up.error;
      attachments.push({ name: file.name, size: file.size, mime: file.type || "", path });
    } else {
      attachments.push({ name: file.name, size: file.size, mime: file.type || "", data_url: await fileToDataUrl(file) });
    }
  }
  return attachments;
}

export const commentsStore = {
  async list(taskId) {
    if (isCloud) {
      const { data, error } = await supabase
        .from("task_comments")
        .select("*")
        .eq("task_id", taskId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data || [];
    }
    return lsRead(LS_KEYS.comments, []).filter((c) => c.task_id === taskId);
  },

  // body: نص الرسالة، files: مصفوفة File (اختياري)
  async create({ task_id, author, author_role, body, files = [] }) {
    const attachments = await uploadAttachments(files, `comments/${task_id}`);
    const rec = { task_id, author: author || "", author_role: author_role || "", body: body || "", attachments };
    if (isCloud) {
      const { data, error } = await supabase.from("task_comments").insert([rec]).select().single();
      if (error) throw error;
      await indexMessage("task_comment", data, { task_id });
      return data;
    }
    const list = lsRead(LS_KEYS.comments, []);
    const r = { id: uid(), created_at: nowISO(), ...rec };
    list.push(r);
    try {
      lsWrite(LS_KEYS.comments, list);
    } catch {
      throw new Error("مساحة التخزين المحلي ممتلئة — جرّب مرفقاً أصغر");
    }
    await indexMessage("task_comment", r, { task_id });
    return r;
  },

  async remove(c) {
    if (isCloud) {
      const paths = (c.attachments || []).map((a) => a.path).filter(Boolean);
      if (paths.length) await supabase.storage.from(FILES_BUCKET).remove(paths);
      const { error } = await supabase.from("task_comments").delete().eq("id", c.id);
      if (error) throw error;
      await indexMessage("task_comment", c, { task_id: c.task_id }, "deleted");
      return;
    }
    lsWrite(LS_KEYS.comments, lsRead(LS_KEYS.comments, []).filter((x) => x.id !== c.id));
    await indexMessage("task_comment", c, { task_id: c.task_id }, "deleted");
  },

  async attachmentUrl(a) {
    if (a.data_url) return a.data_url;
    const { data, error } = await supabase.storage.from(FILES_BUCKET).createSignedUrl(a.path, 60 * 60);
    if (error) throw error;
    return data.signedUrl;
  },

  // الاشتراك في التحديثات الفورية؛ يعيد دالة لإلغاء الاشتراك
  subscribe(taskId, onChange) {
    if (isCloud) {
      const ch = supabase
        .channel(`task_comments:${taskId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "task_comments", filter: `task_id=eq.${taskId}` }, onChange)
        .subscribe();
      // احتياط في حال عدم تفعيل Realtime على الجدول
      const timer = setInterval(onChange, 20000);
      return () => {
        clearInterval(timer);
        supabase.removeChannel(ch);
      };
    }
    // محلياً: مزامنة بين تبويبات المتصفح
    const onStorage = (e) => {
      if (e.key === LS_KEYS.comments) onChange();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  },
};

// ================= المحادثات: عام / مشروع / مهمة =================
// القناة: "general" | "project:<id>" | "task:<id>"
// شات المهمة يُخزَّن في task_comments (commentsStore)، والباقي في chat_messages.
const taskIdOf = (channel) => (String(channel || "").startsWith("task:") ? channel.slice(5) : null);
const missingChatTable = (e) => /chat_messages/.test(e?.message || "") && /(does not exist|schema cache|not find)/i.test(e?.message || "");
const CHAT_SETUP_MSG = "جدول المحادثات غير موجود بعد — شغّل supabase/migrations/2026-10-chat.sql من Supabase.";

export const chatStore = {
  async list(channel) {
    const tid = taskIdOf(channel);
    if (tid) return commentsStore.list(tid);
    if (isCloud) {
      const { data, error } = await supabase.from("chat_messages").select("*").eq("channel", channel).order("created_at", { ascending: true });
      if (error) { if (missingChatTable(error)) return []; throw error; }
      return data || [];
    }
    return lsRead(LS_KEYS.chat, []).filter((m) => m.channel === channel);
  },

  async create({ channel, author, author_role, body, files = [] }) {
    const tid = taskIdOf(channel);
    if (tid) return commentsStore.create({ task_id: tid, author, author_role, body, files });
    const attachments = await uploadAttachments(files, `chat/${String(channel).replace(/[^\w-]+/g, "_")}`);
    const rec = { channel, author: author || "", author_role: author_role || "", body: body || "", attachments };
    if (isCloud) {
      const { data, error } = await supabase.from("chat_messages").insert([rec]).select().single();
      if (error) throw missingChatTable(error) ? new Error(CHAT_SETUP_MSG) : error;
      await indexMessage("chat", data, { channel });
      return data;
    }
    const list = lsRead(LS_KEYS.chat, []);
    const r = { id: uid(), created_at: nowISO(), ...rec };
    list.push(r);
    try {
      lsWrite(LS_KEYS.chat, list);
    } catch {
      throw new Error("مساحة التخزين المحلي ممتلئة — جرّب مرفقاً أصغر");
    }
    await indexMessage("chat", r, { channel });
    return r;
  },

  async remove(m) {
    if (m.task_id) return commentsStore.remove(m);
    if (isCloud) {
      const paths = (m.attachments || []).map((a) => a.path).filter(Boolean);
      if (paths.length) await supabase.storage.from(FILES_BUCKET).remove(paths);
      const { error } = await supabase.from("chat_messages").delete().eq("id", m.id);
      if (error) throw error;
      await indexMessage("chat", m, { channel: m.channel }, "deleted");
      return;
    }
    lsWrite(LS_KEYS.chat, lsRead(LS_KEYS.chat, []).filter((x) => x.id !== m.id));
    await indexMessage("chat", m, { channel: m.channel }, "deleted");
  },

  attachmentUrl: (a) => commentsStore.attachmentUrl(a),

  // الاشتراك في رسائل قناة واحدة؛ يعيد دالة لإلغاء الاشتراك
  subscribe(channel, onChange) {
    const tid = taskIdOf(channel);
    if (tid) return commentsStore.subscribe(tid, onChange);
    if (isCloud) {
      const ch = supabase
        .channel(`chat_messages:${channel}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages" }, (p) => {
          const c = p.new?.channel || p.old?.channel;
          if (!c || c === channel) onChange();
        })
        .subscribe();
      const timer = setInterval(onChange, 20000);
      return () => {
        clearInterval(timer);
        supabase.removeChannel(ch);
      };
    }
    const onStorage = (e) => { if (e.key === LS_KEYS.chat) onChange(); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  },

  // آخر رسائل كل القنوات منذ تاريخ (لحساب غير المقروء): [{ channel, author, created_at }]
  async recent(sinceISO) {
    if (isCloud) {
      const [a, b] = await Promise.all([
        supabase.from("chat_messages").select("channel,author,created_at").gte("created_at", sinceISO).order("created_at", { ascending: false }).limit(2000),
        supabase.from("task_comments").select("task_id,author,created_at").gte("created_at", sinceISO).order("created_at", { ascending: false }).limit(2000),
      ]);
      return [
        ...(a.error ? [] : a.data || []),
        ...(b.error ? [] : (b.data || []).map((c) => ({ channel: `task:${c.task_id}`, author: c.author, created_at: c.created_at }))),
      ];
    }
    return [
      ...lsRead(LS_KEYS.chat, []),
      ...lsRead(LS_KEYS.comments, []).map((c) => ({ ...c, channel: `task:${c.task_id}` })),
    ].filter((m) => (m.created_at || "") >= sinceISO).map(({ channel, author, created_at }) => ({ channel, author, created_at }));
  },

  // أي رسالة جديدة في أي قناة؛ يعيد دالة لإلغاء الاشتراك
  subscribeAll(onChange) {
    if (isCloud) {
      const ch = supabase
        .channel("chat_all")
        .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages" }, onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "task_comments" }, onChange)
        .subscribe();
      const timer = setInterval(onChange, 30000);
      return () => {
        clearInterval(timer);
        supabase.removeChannel(ch);
      };
    }
    const onStorage = (e) => { if (e.key === LS_KEYS.chat || e.key === LS_KEYS.comments) onChange(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("chat:local", onChange);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener("chat:local", onChange); };
  },
};
