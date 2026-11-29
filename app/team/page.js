"use client";

import { normalizeEmail, looksLikeEmail } from "@/lib/authFlow.mjs";
import { NAME_ALIASES, isMe } from "@/lib/mywork.mjs";
import { useEffect, useMemo, useState } from "react";
import { usersStore, tasksStore } from "@/lib/store";
import { useRole } from "@/components/RoleProvider";
import { useNotifications, getNotif } from "@/components/NotificationsProvider";
import Modal from "@/components/Modal";
import Icon from "@/components/Icon";
import ChipMulti from "@/components/ChipMulti";
import { PROJECTS, projManagers, projClients, projMembers, userProjects, isDone } from "@/lib/constants";
import PermissionsMatrix, { PermissionsEditor } from "@/components/PermissionsMatrix";
import { SECTIONS, ABILITIES, LEVELS } from "@/lib/permissions";
import { useLeaves, activeLeaveOf, LEAVE_TYPES } from "@/lib/leaves";
import { isCloud } from "@/lib/supabase";
import { ensureAuthAccount, auditAuthAccounts } from "@/lib/teamAuthClient";

const isActive = (u) => u?.status !== "suspended";

// حالة إشعار البريد المتوقّعة عند إضافة مستخدم (حسب الإعدادات)
function addEmailStatus(prefs, users, newUserEmail) {
  if (!prefs?.emailEnabled) return { ok: false, text: "إشعارات البريد متوقفة (المفتاح الرئيسي)" };
  const n = getNotif(prefs, "person", "create");
  if (!n.on) return { ok: false, text: "إشعار «إضافة مستخدم» متوقف حالياً" };
  const set = new Set();
  (prefs.recipientUsers || []).forEach((name) => {
    const u = users.find((x) => x.name === name);
    if (u?.email) set.add(u.email.trim());
  });
  (prefs.extraEmails || "").split(/[,\s;]+/).forEach((e) => { if (e && e.includes("@")) set.add(e.trim()); });
  // بريد المستخدم الجديد نفسه (رسالة ترحيب)
  const selfSent = prefs.sendToNewUser && newUserEmail && String(newUserEmail).includes("@");
  if (selfSent) set.add(String(newUserEmail).trim());
  const to = [...set];
  if (!to.length) return { ok: false, text: "لا يوجد مستقبِلون محدّدون للإشعار" };
  const selfNote = selfSent ? " (منهم المستخدم الجديد نفسه)" : "";
  return { ok: true, text: `تم إرسال إشعار بريد إلى ${to.length} مستقبِل${selfNote}` };
}

const ROLES = [
  { v: "manager", ar: "مدير" },
  { v: "member", ar: "عضو" },
  { v: "client", ar: "عميل" },
];
const roleAr = (r) => ROLES.find((x) => x.v === r)?.ar || r;
const ROLE_PLURAL = { manager: "المدراء", member: "الأعضاء", client: "العملاء" };
const ROLE_STYLE = {
  manager: { bg: "#fdeceb", color: "#e05a50" },
  member: { bg: "#eaf6ef", color: "#3f9d6d" },
  client: { bg: "#eaf1fd", color: "#2e77e5" },
};
const colorOf = (r) => (r === "manager" ? "#e05a50" : r === "client" ? "#2e77e5" : "#3f9d6d");
const PROJ_COLORS = ["#e05a50", "#3f8e7f", "#2563eb", "#7c3aed", "#d97706", "#0d9488", "#db2777"];
const projColor = (n) => {
  const s = String(n || "?");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h + s.charCodeAt(i)) % PROJ_COLORS.length;
  return PROJ_COLORS[h];
};

// وصف عبء العمل حسب عدد المهام المفتوحة
function loadInfo(open) {
  if (open >= 6) return { ar: "مرتفع", color: "#dc2626", bg: "#fdecec" };
  if (open >= 3) return { ar: "متوسط", color: "#d97706", bg: "#fbf0de" };
  return { ar: "خفيف", color: "#16a34a", bg: "#e6f5ec" };
}
const pct = (open) => Math.max(6, Math.min(100, Math.round((open / 8) * 100)));

// هل هذه المهمة مسندة لهذا المستخدم؟
function taskFor(t, name, user) {
  const a = (t.assigned_to || "").trim().toLowerCase();
  const n = (name || "").trim().toLowerCase();
  if (!a || !n) return false;
  if (a === n || a.includes(n) || n.includes(a)) return true;
  const aliases = NAME_ALIASES[name] || [];
  return aliases.some((tok) => a.includes(tok)) || isMe(t.assigned_to, user || name);
}

export default function TeamPage() {
  const { can, reloadUsers, projects, canManagePerms } = useRole();
  const canManage = can("team", "edit");
  const { leaves } = useLeaves();
  const [tab, setTab] = useState("members");
  const [permUser, setPermUser] = useState(null);
  const [picked, setPicked] = useState([]); // تحديد متعدد للإجراءات الجماعية
  const [bulkRole, setBulkRole] = useState("");
  const { notifyPrefs } = useNotifications();
  const [users, setUsers] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);
  const [added, setAdded] = useState(null); // تأكيد بعد إضافة مستخدم
  // حسابات الدخول (Supabase Auth): التسجيل الذاتي مقفل، فالمدير ينشئ حساب كل موظف من هنا
  const [authMissing, setAuthMissing] = useState(() => new Set()); // معرّفات موظفين بلا حساب دخول
  const [authNote, setAuthNote] = useState(null); // { tone: ok|warn, text }
  const [fixingId, setFixingId] = useState(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");

  async function reload() {
    setUsers(await usersStore.list());
    reloadUsers();
    refreshAuthAudit();
  }

  async function refreshAuthAudit() {
    if (!isCloud || !canManage) return;
    const r = await auditAuthAccounts();
    if (r.ok) setAuthMissing(new Set((r.missing || []).map((x) => x.id)));
    else if (r.code === "service_key_missing") setAuthNote({ tone: "warn", text: r.error });
  }

  // ينشئ حساب الدخول للبريد (إن لم يوجد) ويعرض النتيجة
  async function provisionAuth(u, { quiet = false } = {}) {
    if (!isCloud || !u?.email) return null;
    const r = await ensureAuthAccount(u.email);
    if (r.skipped) return null;
    if (r.ok) {
      setAuthMissing((s) => { const n = new Set(s); n.delete(u.id); return n; });
      if (!quiet) setAuthNote({ tone: "ok", text: `${u.name}: ${r.message}` });
    } else {
      setAuthNote({ tone: "warn", text: `${u.name}: ${r.error || "تعذّر إنشاء حساب الدخول."}` });
    }
    return r;
  }

  async function fixAuth(u) {
    setFixingId(u.id);
    try { await provisionAuth(u); } finally { setFixingId(null); }
  }
  useEffect(() => {
    try { if (new URLSearchParams(window.location.search).get("tab") === "perms") setTab("perms"); } catch {}
    reload().catch(() => setUsers([]));
    tasksStore.list().then(setTasks).catch(() => {});
  }, []);

  // إحصاءات لكل مستخدم
  const stat = useMemo(() => {
    const map = {};
    (users || []).forEach((u) => {
      const mine = tasks.filter((t) => taskFor(t, u.name, u));
      const open = mine.filter((t) => !isDone(t)).length;
      const done = mine.filter((t) => isDone(t)).length;
      const projs = (projects || [])
        .filter((p) => projManagers(p).includes(u.name) || projMembers(p).includes(u.name) || projClients(p).includes(u.name))
        .map((p) => p.name);
      map[u.id] = { open, done, projs, total: mine.length };
    });
    return map;
  }, [users, tasks, projects]);

  const totals = useMemo(() => {
    const list = users || [];
    const active = list.filter((u) => isActive(u)).length;
    const openTasks = tasks.filter((t) => !isDone(t)).length;
    const overloaded = list.filter((u) => (stat[u.id]?.open || 0) >= 6).length;
    const away = list.filter((u) => activeLeaveOf(leaves, u.name)).length;
    return { total: list.length, active, openTasks, overloaded, away };
  }, [users, tasks, stat, leaves]);

  async function del(u) {
    if (!confirm(`حذف المستخدم؟\n\n${u.name}`)) return;
    await usersStore.remove(u.id);
    await reload();
  }
  async function toggleActive(u) {
    const off = isActive(u);
    if (off && !confirm(`إيقاف حساب ${u.name}؟\nلن يتمكن من الدخول للنظام حتى تعيد تفعيله.`)) return;
    await usersStore.update(u.id, { status: off ? "suspended" : "active" });
    await reload();
  }
  const togglePick = (id) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  async function bulk(action) {
    const list = (users || []).filter((u) => picked.includes(u.id));
    if (!list.length) return;
    if (action === "delete" && !confirm(`حذف ${list.length} مستخدم نهائياً؟`)) return;
    for (const u of list) {
      if (action === "role" && bulkRole) await usersStore.update(u.id, { role: bulkRole });
      if (action === "suspend") await usersStore.update(u.id, { status: "suspended" });
      if (action === "activate") await usersStore.update(u.id, { status: "active" });
      if (action === "delete") await usersStore.remove(u.id);
    }
    setPicked([]); setBulkRole("");
    await reload();
  }

  if (!users) return <div className="empty">جاري التحميل…</div>;

  const s = q.trim().toLowerCase();
  const filtered = users.filter((u) => {
    if (filter !== "all" && u.role !== filter) return false;
    if (s && !`${u.name} ${u.title || ""}`.toLowerCase().includes(s)) return false;
    return true;
  });
  const grouped = ROLES.map((r) => ({ ...r, list: filtered.filter((u) => u.role === r.v) })).filter((g) => g.list.length);

  const STAT_CARDS = [
    { n: totals.total, l: "إجمالي الأعضاء", ic: "users", color: "#e05a50", bg: "#fdeceb" },
    { n: totals.active, l: "حسابات مفعّلة", ic: "check", color: "#3f9d6d", bg: "#eaf6ef" },
    { n: totals.openTasks, l: "مهام مفتوحة", ic: "tasks", color: "#2e77e5", bg: "#eaf1fd" },
    { n: totals.away, l: "في إجازة اليوم", ic: "sun", color: "#c88a2e", bg: "#fbf0de" },
  ];

  return (
    <div>
      <div className="mtg-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <h1 style={{ fontSize: 26, fontWeight: 800, color: "var(--ink)", margin: 0 }}>الفريق</h1>
            <span className="cnt-pill">{users.length} مستخدم</span>
          </div>
          <p style={{ color: "var(--muted)", fontSize: 14.5, marginTop: 4 }}>المستخدمون وأدوارهم وصلاحياتهم وأعباء عملهم</p>
        </div>
        {canManage && (
          <button className="btn primary" onClick={() => setEditing({})} style={{ padding: "13px 22px", fontSize: 15, borderRadius: 14 }}>+ إضافة مستخدم</button>
        )}
      </div>

      <div className="tm-stats">
        {STAT_CARDS.map((c) => (
          <div className="tm-stat" key={c.l}>
            <div className="ic" style={{ background: c.bg, color: c.color }}><Icon name={c.ic} size={23} /></div>
            <div>
              <div className="num">{c.n}</div>
              <div className="lbl">{c.l}</div>
            </div>
          </div>
        ))}
      </div>

      {authNote && (
        <div className={`tm-authnote ${authNote.tone}`} role="status">
          <Icon name={authNote.tone === "ok" ? "check" : "alert"} size={16} />
          <span style={{ flex: 1 }}>{authNote.text}</span>
          <button className="btn sm ghost" onClick={() => setAuthNote(null)}>إغلاق</button>
        </div>
      )}
      {canManage && authMissing.size > 0 && !authNote && (
        <div className="tm-authnote warn" role="status">
          <Icon name="alert" size={16} />
          <span style={{ flex: 1 }}>{authMissing.size} موظف بلا حساب دخول — لن يقدروا يدخلون لأن التسجيل الذاتي مقفل. اضغط زر البريد بجانب كل واحد («إصلاح حساب الدخول»).</span>
        </div>
      )}

      <div className="tm-tabs">
        <button className={tab === "members" ? "on" : ""} onClick={() => setTab("members")}><Icon name="users" size={16} /> الأعضاء <span className="cnt">{users.length}</span></button>
        <button className={tab === "perms" ? "on" : ""} onClick={() => setTab("perms")}><Icon name="shield" size={16} /> الصلاحيات</button>
      </div>

      {tab === "perms" ? (
        <div className="card">
          <div className="section-title"><span>مصفوفة الصلاحيات</span></div>
          <p className="muted" style={{ fontSize: 12.5, margin: "-4px 0 14px" }}>
            لكل شخص ولكل قسم: <b>بلا</b> (لا يظهر له القسم) · <b>اطلاع</b> · <b>تعديل</b>. اضغط الخانة للتبديل، أو اضغط اسم الشخص لتعديل كل صلاحياته بما فيها الصلاحيات الخاصة.
            الافتراضي يتبع الدور، وأي تعديل يُحفظ كتخصيص لهذا الشخص.
          </p>
          <PermissionsMatrix onEditUser={(u) => setPermUser(u)} />
        </div>
      ) : (<>
      <div className="tm-toolbar">
        <div className="mtg-search" style={{ flex: 1, minWidth: 220, marginBottom: 0 }}>
          <span style={{ color: "var(--muted)", display: "inline-flex" }}><Icon name="search" size={18} /></span>
          <input placeholder="ابحث بالاسم أو المسمّى…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="tm-filters">
          <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>الكل</button>
          {ROLES.map((r) => (
            <button key={r.v} className={filter === r.v ? "on" : ""} onClick={() => setFilter(r.v)}>{ROLE_PLURAL[r.v]}</button>
          ))}
        </div>
      </div>

      {canManage && picked.length > 0 && (
        <div className="tm-bulk">
          <span>تم تحديد {picked.length}</span>
          <select value={bulkRole} onChange={(e) => setBulkRole(e.target.value)}>
            <option value="">تغيير الدور إلى…</option>
            {ROLES.map((r) => <option key={r.v} value={r.v}>{r.ar}</option>)}
          </select>
          {bulkRole && <button className="btn" onClick={() => bulk("role")}>تطبيق</button>}
          <button className="btn" onClick={() => bulk("activate")}>تفعيل</button>
          <button className="btn" onClick={() => bulk("suspend")}>إيقاف</button>
          <button className="btn danger" onClick={() => bulk("delete")}>حذف</button>
          <button className="btn ghost" style={{ marginInlineStart: "auto", color: "#fff" }} onClick={() => setPicked([])}>إلغاء التحديد</button>
        </div>
      )}

      {grouped.length === 0 ? (
        <div className="mtg-empty">لا يوجد أعضاء مطابقون.</div>
      ) : (
        <div className="tm-groups">
          {grouped.map((g) => (
            <div key={g.v}>
              <div className="mtg-sec"><span className="bar" /><h2>{ROLE_PLURAL[g.v]}</h2><span style={{ color: "var(--muted)", fontSize: 13 }}>({g.list.length})</span></div>
              <div className="tm-grid">
                {g.list.map((u) => {
                  const st = stat[u.id] || { open: 0, projs: [] };
                  const li = loadInfo(st.open);
                  const rs = ROLE_STYLE[u.role] || ROLE_STYLE.member;
                  return (
                    <div className={`tm-card${isActive(u) ? "" : " off"}`} key={u.id} onClick={() => setDetail(u)}>
                      {canManage && <input type="checkbox" className="tm-sel" checked={picked.includes(u.id)} onClick={(e) => e.stopPropagation()} onChange={() => togglePick(u.id)} />}
                      <div className="top">
                        <div className="tm-av-wrap">
                          <div className="tm-av" style={{ background: colorOf(u.role) }}>{u.name.slice(0, 1)}</div>
                          <span className="tm-dot" style={{ background: st.open > 0 ? "#3f9d6d" : "#c9bfad" }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="nm">{u.name}</div>
                          <div className="ti">{u.title || "—"}{u.department ? ` · ${u.department}` : ""}</div>
                          {(() => { const lv = activeLeaveOf(leaves, u.name); return lv ? <span className="tm-away"><Icon name="sun" size={12} /> {LEAVE_TYPES[lv.type]?.ar || "إجازة"} حتى {lv.end}</span> : null; })()}
                          {!isActive(u) && <span className="tm-status" style={{ background: "#fdeceb", color: "#e0574e" }}>موقوف</span>}
                        </div>
                        <span className="tm-role" style={{ background: rs.bg, color: rs.color }}>{roleAr(u.role)}</span>
                      </div>
                      {st.projs.length > 0 && (
                        <div className="tm-tags">
                          {st.projs.slice(0, 3).map((p) => (
                            <span className="tm-tag" key={p} style={{ background: `${projColor(p)}18`, color: projColor(p) }}>{p}</span>
                          ))}
                          {st.projs.length > 3 && <span className="tm-tag">+{st.projs.length - 3}</span>}
                        </div>
                      )}
                      <div className="tm-load">
                        <div className="tm-load-h">
                          <span className="k">عبء العمل · {st.open} مهام</span>
                          <span className="tm-load-lbl" style={{ background: li.bg, color: li.color }}>{li.ar}</span>
                        </div>
                        <div className="tm-bar"><span style={{ width: `${pct(st.open)}%`, background: li.color }} /></div>
                      </div>
                      <div className="tm-foot">
                        <span className="em">
                          {u.email || "—"}
                          {authMissing.has(u.id) && <span className="tm-noauth" title="لا يملك حساب دخول بعد — اضغط «إصلاح حساب الدخول»">بلا حساب دخول</span>}
                        </span>
                        {canManage && (
                          <div className="acts">
                            {isCloud && u.email && isActive(u) && (
                              <button className={`tm-ib${authMissing.has(u.id) ? " warn" : ""}`} disabled={fixingId === u.id} onClick={(e) => { e.stopPropagation(); fixAuth(u); }} title="إصلاح حساب الدخول (ينشئه إن لم يوجد)"><Icon name="mail" size={15} /></button>
                            )}
                            <button className="tm-ib" onClick={(e) => { e.stopPropagation(); setPermUser(u); }} title="الصلاحيات"><Icon name="shield" size={15} /></button>
                            <button className="tm-ib" onClick={(e) => { e.stopPropagation(); toggleActive(u); }} title={isActive(u) ? "إيقاف الحساب" : "تفعيل الحساب"}><Icon name={isActive(u) ? "lock" : "check"} size={15} /></button>
                            <button className="tm-ib" onClick={(e) => { e.stopPropagation(); setEditing(u); }} title="تعديل"><Icon name="edit" size={15} /></button>
                            <button className="tm-ib del" onClick={(e) => { e.stopPropagation(); del(u); }} title="حذف"><Icon name="trash" size={15} /></button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      </>)}

      {detail && (
        <MemberDrawer
          u={detail}
          stat={stat[detail.id] || { open: 0, done: 0, projs: [] }}
          canManage={canManage}
          leave={activeLeaveOf(leaves, detail.name)}
          onClose={() => setDetail(null)}
          onEdit={() => { setDetail(null); setEditing(detail); }}
          onPerms={() => { setPermUser(detail); setDetail(null); }}
          onToggle={async () => { await toggleActive(detail); setDetail(null); }}
        />
      )}

      {permUser && (
        <Modal title="صلاحيات المستخدم" wide onClose={() => setPermUser(null)}>
          <PermissionsEditor user={permUser} onDone={() => setPermUser(null)} />
        </Modal>
      )}

      {editing && (
        <Modal title={editing.id ? "تعديل مستخدم" : "إضافة مستخدم"} onClose={() => setEditing(null)}>
          <UserForm
            initial={editing.id ? editing : null}
            projectNames={(projects || []).map((p) => p.name)}
            people={(users || []).filter((x) => x.role !== "client" && x.id !== editing.id).map((x) => x.name)}
            onCancel={() => setEditing(null)}
            onSave={async (payload) => {
              try {
                // البريد هو مفتاح الدخول: موحّد (أحرف صغيرة بلا مسافات/محارف خفية) وغير مكرر
                if (payload.email) {
                  payload = { ...payload, email: normalizeEmail(payload.email) };
                  const dup = (users || []).find((x) => x.id !== editing.id && normalizeEmail(x.email) === payload.email);
                  if (dup) { alert(`البريد ${payload.email} مستخدم لـ«${dup.name}». كل شخص يحتاج بريداً مختلفاً للدخول.`); return; }
                  if (!looksLikeEmail(payload.email)) { alert("صيغة البريد غير صحيحة. اكتب البريد كاملاً مثل name@seemprime.sa"); return; }
                }
                if (editing.id) {
                  await usersStore.update(editing.id, payload);
                  setEditing(null);
                  // تغيّر البريد → حساب دخول للبريد الجديد
                  const before = String(editing.email || "").trim().toLowerCase();
                  const after = String(payload.email || "").trim().toLowerCase();
                  if (after && after !== before) await provisionAuth({ ...editing, ...payload });
                  await reload();
                } else {
                  const created = await usersStore.create(payload);
                  setEditing(null);
                  const auth = payload.email ? await provisionAuth({ ...payload, ...(created || {}) }, { quiet: true }) : null;
                  await reload();
                  const joined = new Date(created?.created_at || Date.now())
                    .toLocaleDateString("ar-SA-u-ca-gregory-nu-latn", { year: "numeric", month: "long", day: "numeric" });
                  setAdded({
                    name: (created || payload).name,
                    joined,
                    email: addEmailStatus(notifyPrefs, users || [], (created || payload).email),
                    auth: !isCloud ? null : !payload.email
                      ? { ok: false, text: "بلا بريد — لن يقدر يدخل حتى يُضاف بريده." }
                      : auth?.ok ? { ok: true, text: auth.message } : { ok: false, text: auth?.error || "تعذّر إنشاء حساب الدخول." },
                  });
                }
              } catch (err) {
                // لا نُغلق النموذج عند الفشل، ونُظهر السبب بدل الصمت
                const msg = err?.message || String(err);
                const missingCol = /column .* does not exist|could not find|schema cache/i.test(msg);
                alert(
                  "تعذّر حفظ المستخدم ❌\n\n" + msg +
                  (missingCol
                    ? "\n\nالسبب على الأرجح: جدول المستخدمين في قاعدة البيانات ينقصه عمود (phone / projects). شغّل ملف supabase/schema.sql مرة واحدة لإضافته."
                    : "")
                );
              }
            }}
          />
        </Modal>
      )}

      {added && (
        <Modal title="تمت إضافة المستخدم" onClose={() => setAdded(null)}>
          <div style={{ textAlign: "center", padding: "6px 4px 2px" }}>
            <div style={{ width: 62, height: 62, borderRadius: "50%", background: "#e6f5ec", color: "#16a34a", display: "grid", placeItems: "center", margin: "0 auto 12px" }}>
              <Icon name="check" size={30} />
            </div>
            <div style={{ fontSize: 18, fontWeight: 800, color: "var(--ink)" }}>{added.name}</div>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>أُضيف إلى النظام بنجاح</div>
          </div>

          <div style={{ marginTop: 16, border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
              <span style={{ color: "var(--muted)", display: "inline-flex" }}><Icon name="clock" size={18} /></span>
              <div>
                <div className="muted" style={{ fontSize: 11.5 }}>تاريخ الانضمام</div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{added.joined}</div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px" }}>
              <span style={{ color: added.email.ok ? "#16a34a" : "var(--muted)", display: "inline-flex" }}>
                <Icon name={added.email.ok ? "check" : "mail"} size={18} />
              </span>
              <div>
                <div className="muted" style={{ fontSize: 11.5 }}>إشعار البريد</div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: added.email.ok ? "#16a34a" : "var(--text-2)" }}>{added.email.text}</div>
              </div>
            </div>
            {added.auth && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderTop: "1px solid var(--border)" }}>
                <span style={{ color: added.auth.ok ? "#16a34a" : "#b45309", display: "inline-flex" }}>
                  <Icon name={added.auth.ok ? "check" : "alert"} size={18} />
                </span>
                <div>
                  <div className="muted" style={{ fontSize: 11.5 }}>حساب الدخول</div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: added.auth.ok ? "#16a34a" : "#b45309" }}>{added.auth.text}</div>
                </div>
              </div>
            )}
          </div>

          <div className="modal-actions" style={{ marginTop: 18 }}>
            <button className="btn primary" onClick={() => setAdded(null)}>تم</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function MemberDrawer({ u, stat, canManage, leave, onClose, onEdit, onPerms, onToggle }) {
  const { permsOf } = useRole();
  useEffect(() => {
    function onKey(e) { if (e.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const li = loadInfo(stat.open);
  const pr = permsOf(u);
  const joined = u.created_at ? new Date(u.created_at).toLocaleDateString("ar-SA-u-ca-gregory-nu-latn", { year: "numeric", month: "long" }) : "—";

  return (
    <div className="tm-drawer-wrap" onMouseDown={onClose}>
      <div className="tm-drawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="tm-dhead">
          <button className="x" onClick={onClose}><Icon name="close" size={16} /></button>
          <div className="row">
            <div className="av">{u.name.slice(0, 1)}</div>
            <div>
              <div className="nm">{u.name}</div>
              <div className="ti">{u.title || "—"}</div>
              <span className="rl">{roleAr(u.role)}</span>
              {!isActive(u) && <span className="rl" style={{ background: "#fdeceb", color: "#e0574e", marginInlineStart: 6 }}>موقوف</span>}
            </div>
          </div>
        </div>
        <div className="tm-dbody">
          <div className="tm-box">
            <div className="h">معلومات التواصل</div>
            <div className="tm-contact">
              <div className="li"><span className="ico"><Icon name="mail" size={17} /></span>{u.email || "—"}</div>
              {u.phone && <div className="li"><span className="ico"><Icon name="phone" size={17} /></span>{u.phone}</div>}
              <div className="li"><span className="ico"><Icon name="clock" size={17} /></span>انضم في {u.start_date || joined}</div>
              {u.department && <div className="li"><span className="ico"><Icon name="briefcase" size={17} /></span>{u.department}</div>}
              {u.reports_to && <div className="li"><span className="ico"><Icon name="users" size={17} /></span>المسؤول المباشر: {u.reports_to}</div>}
              {leave && <div className="li" style={{ color: "#b45309" }}><span className="ico"><Icon name="sun" size={17} /></span>{LEAVE_TYPES[leave.type]?.ar || "إجازة"} من {leave.start} إلى {leave.end}</div>}
            </div>
            {u.notes && <div className="muted" style={{ fontSize: 13, marginTop: 10, whiteSpace: "pre-wrap" }}>{u.notes}</div>}
          </div>

          <div className="tm-mini">
            <div className="cell"><div className="n">{stat.open}</div><div className="l">مهام مفتوحة</div></div>
            <div className="cell"><div className="n" style={{ color: "#3f9d6d" }}>{stat.done}</div><div className="l">منجزة</div></div>
            <div className="cell"><div className="n">{stat.projs.length}</div><div className="l">مشاريع</div></div>
          </div>

          <div className="tm-box">
            <div className="tm-load-h" style={{ marginBottom: 10 }}>
              <span className="k" style={{ color: "var(--muted)", fontSize: 12.5, fontWeight: 700 }}>عبء العمل الحالي</span>
              <span className="tm-load-lbl" style={{ background: li.bg, color: li.color }}>{li.ar}</span>
            </div>
            <div className="tm-bar" style={{ height: 9 }}><span style={{ width: `${pct(stat.open)}%`, background: li.color }} /></div>
          </div>

          {stat.projs.length > 0 && (
            <div className="tm-box">
              <div className="h">المشاريع المسندة</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {stat.projs.map((p) => (
                  <span className="tm-tag" key={p} style={{ background: `${projColor(p)}18`, color: projColor(p) }}>{p}</span>
                ))}
              </div>
            </div>
          )}

          <div className="tm-box">
            <div className="h">الصلاحيات</div>
            <div className="tm-perm">
              {SECTIONS.map((sct) => {
                const lvl = pr.sections[sct.key] || "none";
                return (
                  <div className="li" key={sct.key}>
                    <span>{sct.ar}</span>
                    <span className={lvl === "none" ? "no" : "yes"}>{LEVELS.find((l) => l.key === lvl)?.ar}</span>
                  </div>
                );
              })}
              {ABILITIES.map((a) => (
                <div className="li" key={a.key}>
                  <span>{a.ar}</span>
                  <span className={pr.abilities[a.key] ? "yes" : "no"}>{pr.abilities[a.key] ? "✓" : "—"}</span>
                </div>
              ))}
            </div>
          </div>

          {canManage && (
            <div className="tm-dactions">
              <button className="btn primary" style={{ flex: 1, justifyContent: "center", padding: 13, borderRadius: 13 }} onClick={onEdit}>تعديل البيانات</button>
              <button className="btn" style={{ flex: 1, justifyContent: "center", padding: 13, borderRadius: 13 }} onClick={onPerms}><Icon name="shield" size={16} /> الصلاحيات</button>
              <button className="btn ghost" style={{ justifyContent: "center", padding: 13, borderRadius: 13 }} onClick={onToggle} title={isActive(u) ? "إيقاف الحساب" : "تفعيل الحساب"}><Icon name={isActive(u) ? "lock" : "check"} size={16} /></button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function UserForm({ initial, projectNames = [], people = [], onSave, onCancel }) {
  const [f, setF] = useState({
    name: "", role: "member", title: "", email: "", phone: "", department: "", reports_to: "", start_date: "", notes: "", status: "active",
    ...(initial || {}),
    projects: userProjects(initial || {}),
    aliasesText: Array.isArray(initial?.aliases) ? initial.aliases.join("، ") : "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  const options = projectNames.length ? projectNames : PROJECTS;

  async function submit(e) {
    e.preventDefault();
    if (!f.name.trim()) return;
    setSaving(true);
    try {
      const isClient = f.role === "client";
      const projects = isClient ? f.projects : [];
      const { aliasesText, ...rest } = f;
      const aliases = String(aliasesText || "").split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
      await onSave({ ...rest, aliases, projects, project: isClient ? (projects[0] || "") : "" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="form-grid">
        <label className="field full">
          <span>الاسم *</span>
          <input value={f.name} onChange={set("name")} placeholder="الاسم الكامل" required />
        </label>
        <label className="field">
          <span>المسمّى الوظيفي</span>
          <input value={f.title} onChange={set("title")} placeholder="مثال: مصمم جرافيك" />
        </label>
        <label className="field">
          <span>الدور</span>
          <select value={f.role} onChange={set("role")}>
            {ROLES.map((r) => <option key={r.v} value={r.v}>{r.ar}</option>)}
          </select>
        </label>
        <label className="field">
          <span>البريد الإلكتروني</span>
          <input value={f.email} onChange={set("email")} placeholder="name@seemprime.sa" />
        </label>
        <label className="field">
          <span>الجوال</span>
          <input value={f.phone} onChange={set("phone")} placeholder="05xxxxxxxx" />
        </label>
        <label className="field">
          <span>القسم / الفريق</span>
          <input value={f.department || ""} onChange={set("department")} placeholder="مثال: التسويق، التطوير" list="dept-list" />
          <datalist id="dept-list">{["الإدارة", "إدارة المشاريع", "التسويق", "المحتوى", "التصميم", "التطوير (IT)", "المالية"].map((d) => <option key={d} value={d} />)}</datalist>
        </label>
        <label className="field full">
          <span>أسماء بديلة (كما تظهر في المهام القديمة، مفصولة بفاصلة)</span>
          <input value={f.aliasesText} onChange={set("aliasesText")} placeholder="مثال: Ohood، Ohood (IT)" />
        </label>
        <label className="field">
          <span>المسؤول المباشر</span>
          <select value={f.reports_to || ""} onChange={set("reports_to")}>
            <option value="">—</option>
            {people.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="field">
          <span>تاريخ الانضمام</span>
          <input type="date" value={f.start_date || ""} onChange={set("start_date")} />
        </label>
        <label className="field">
          <span>حالة الحساب</span>
          <select value={f.status || "active"} onChange={set("status")}>
            <option value="active">مفعّل</option>
            <option value="suspended">موقوف (لا يستطيع الدخول)</option>
          </select>
        </label>
        <label className="field full">
          <span>ملاحظات</span>
          <textarea rows={2} value={f.notes || ""} onChange={set("notes")} placeholder="مهارات، مسؤوليات، أي ملاحظة داخلية…" />
        </label>
        {f.role === "client" && (
          <div className="field full">
            <span style={{ display: "block", fontSize: 12.5, color: "var(--text-2)", marginBottom: 6, fontWeight: 700 }}>
              المشاريع المرتبطة (يرى العميل هذه المشاريع فقط — يمكن اختيار أكثر من مشروع)
            </span>
            <ChipMulti
              options={options}
              value={f.projects}
              onChange={(v) => setF((s) => ({ ...s, projects: v }))}
              empty="أضِف مشاريع أولاً"
            />
          </div>
        )}
      </div>
      <div className="modal-actions">
        <button type="submit" className="btn primary" disabled={saving}>{saving ? "جاري الحفظ…" : "حفظ"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}
