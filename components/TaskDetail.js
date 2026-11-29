"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toHref } from "@/lib/links.mjs";
import Badge from "@/components/Badge";
import Icon from "@/components/Icon";
import TaskChat from "@/components/TaskChat";
import { filesStore, tasksStore } from "@/lib/store";
import { useRole } from "@/components/RoleProvider";
import { useAmalEnabled } from "@/lib/amalPref";
import ReviewDialog from "@/components/ReviewDialog";
import { exceptionalApprove } from "@/lib/workflow";
import { useProjectChains, templateFor, effectiveChain } from "@/lib/projectChain";
import { stepBlock, recallInfo, recallPatch } from "@/lib/mywork.mjs";
import { useNotifications } from "@/components/NotificationsProvider";
import { STATUS_META, PRIORITY_META, HEALTH_META, REVIEW_META, CHAIN_TYPE_META, normalizeChain, chainHolder, chainProgress, isOverdue, taskProgress, isFinanceFile, isDone, canExceptionalApprove } from "@/lib/constants";

const FLOW = ["Not Started", "In Progress", "Pending Review", "Approved"];
const fmtAt = (iso) => (iso ? new Date(iso).toLocaleString("ar-SA-u-ca-gregory-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

const LINK_TYPES = ["مستند", "تسجيل", "رابط", "مرجع"];

const AV_COLORS = ["#e05a50", "#3f8e7f", "#2563eb", "#7c3aed", "#d97706", "#0d9488", "#db2777"];
const colorFor = (name) => {
  const s = String(name || "?");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h + s.charCodeAt(i)) % AV_COLORS.length;
  return AV_COLORS[h];
};

export default function TaskDetail({ task, onClose, onEdit, onDelete, onUpdate, onChanged, openEditOnRecall = false }) {
  const { users, readOnly, canDeliver, projects, viewer, canManage, perms, decisionBlockFor } = useRole();
  const [amalOn] = useAmalEnabled();
  const { chains } = useProjectChains();
  const [files, setFiles] = useState([]);
  const [taskFiles, setTaskFiles] = useState([]);
  const [dialog, setDialog] = useState(null); // submit | approve | revision
  const [uploading, setUploading] = useState(false);
  const [t, setT] = useState(task);
  const [chatCount, setChatCount] = useState(0);
  const chatRef = useRef(null);
  const [handTo, setHandTo] = useState("");
  const [handNote, setHandNote] = useState("");
  const [newLink, setNewLink] = useState({ type: "مستند", label: "", url: "" });
  const { announce } = useNotifications() || {};
  const [recalling, setRecalling] = useState(false); // نموذج «سحب المهمة لعندي»
  const [recallNote, setRecallNote] = useState("");
  const [recallBusy, setRecallBusy] = useState(false);

  useEffect(() => setT(task), [task]);

  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    filesStore.list().then((all) => {
      setTaskFiles(all.filter((f) => f.task_id && f.task_id === task.id));
      setFiles(all.filter((f) => f.project === task.project && !f.task_id && !isFinanceFile(f)));
    }).catch(() => {});
    return () => window.removeEventListener("keydown", onKey);
  }, [task, onClose]);

  const val = (v) => (v && String(v).trim() ? v : "—");
  const handoffs = useMemo(() => (Array.isArray(t.handoffs) ? t.handoffs : []), [t]);
  const links = useMemo(() => (Array.isArray(t.links) ? t.links : []), [t]);
  // السلسلة الفعلية = سلسلة المشروع (إلزامية) + حالة خطواتها في هذه المهمة
  const chain = useMemo(() => effectiveChain(templateFor(chains, projects, t.project), t.chain), [t, chains, projects]);
  const prog = chainProgress(chain);
  const activeIdx = chain.findIndex((s) => s.status !== "done" && s.status !== "approved" && s.status !== "rejected");
  const holder = chainHolder(chain) || t.holder || t.waiting_on || t.assigned_to || "—";

  async function persist(patch) {
    setT((s) => ({ ...s, ...patch }));
    if (onUpdate) await onUpdate(t.id, patch);
  }

  // سحب المهمة لعندي للتعديل — صاحب المهمة أو من أرسلها/حوّلها
  const recall = readOnly ? { can: false } : recallInfo(t, chain, viewer);
  async function doRecall() {
    if (!recall.can || recallBusy) return;
    setRecallBusy(true);
    try {
      const patch = recallPatch(t, chain, viewer, recallNote);
      const fresh = await tasksStore.update(t.id, patch, { action: "update", entity: "" });
      const next = { ...t, ...patch, ...(fresh || {}) };
      setT(next);
      // إشعار من كانت عنده + تسجيل في سجل الأنشطة
      if (announce) {
        await announce({
          title: `${viewer?.name || ""} سحب المهمة «${t.task}» من ${recall.from} للتعديل`,
          tone: "info", entity: "مهمة", label: t.task, action: "recall",
          people: [recall.from, t.assigned_to].filter(Boolean), audience: "none",
        });
      }
      setRecalling(false);
      setRecallNote("");
      if (onChanged) await onChanged();
      // افتح نموذج التعديل مباشرة (في صفحة المهام)
      if (openEditOnRecall && onEdit) onEdit(next);
    } catch (e) {
      alert(`تعذّر سحب المهمة: ${e?.message || ""}`);
    } finally {
      setRecallBusy(false);
    }
  }

  async function doHandoff() {
    if (!handTo) return;
    const entry = { from: holder, to: handTo, note: handNote, at: new Date().toISOString() };
    await persist({ holder: handTo, handoffs: [...handoffs, entry] });
    setHandTo("");
    setHandNote("");
  }

  // تنفيذ إجراء على خطوة السلسلة (إنجاز عمل / اعتماد / رفض)
  // الرفض يتطلب سبباً، وكل إجراء يُسجَّل في سجل القرارات
  async function actStep(i, decision) {
    const block = stepBlock(t, chain[i], viewer, perms.abilities, canManage);
    if (block) { alert(block); return; }
    let note = "";
    if (decision === "rejected") {
      note = (prompt("سبب الرفض (يصل لصاحب المهمة):") || "").trim();
      if (!note) return;
    }
    const at = new Date().toISOString();
    const next = chain.map((s, j) => (j === i ? { ...s, status: decision, at, by: viewer?.name || "", note } : s));
    const reviews = Array.isArray(t.reviews) ? t.reviews : [];
    const label = [chain[i]?.person, chain[i]?.action].filter(Boolean).join(" — ");
    const patch = { chain: next, reviews: [...reviews, { decision: `step_${decision}`, by: viewer?.name || "", at, note: [label, note].filter(Boolean).join(": ") }] };
    const p = chainProgress(next);
    if (p && p.complete) {
      patch.approval_status = "Approved";
    } else if (decision === "rejected") {
      patch.approval_status = "Rejected";
      patch.health = "At Risk";
    }
    await persist(patch);
  }

  async function addLink() {
    if (!newLink.url.trim()) return;
    await persist({ links: [...links, { ...newLink, label: newLink.label || newLink.url }] });
    setNewLink({ type: "مستند", label: "", url: "" });
  }

  async function removeLink(i) {
    await persist({ links: links.filter((_, j) => j !== i) });
  }

  // رفع مرفق (ملف) خاص بهذه المهمة
  async function uploadFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const rec = await filesStore.upload(file, { project: t.project, category: "مرفق مهمة", note: t.task, task_id: t.id });
      if (rec) setTaskFiles((l) => [rec, ...l]);
    } catch (err) {
      alert(`تعذّر رفع الملف: ${err?.message || ""}`);
    } finally {
      setUploading(false);
    }
  }
  async function openFile(f) { window.open(await filesStore.getUrl(f), "_blank"); }
  async function removeFile(f) {
    if (!confirm(`حذف المرفق؟\n${f.name}`)) return;
    await filesStore.remove(f);
    setTaskFiles((l) => l.filter((x) => x.id !== f.id));
  }

  // بعد قرار (إرسال/اعتماد/تعديل): أعد تحميل المهمة والصفحة الأم
  async function afterDecision() {
    const fresh = (await tasksStore.list().catch(() => [])).find((x) => x.id === t.id);
    if (fresh) setT(fresh);
    if (onChanged) await onChanged();
  }

  const overdue = isOverdue(t);
  const pct = taskProgress(t);
  const reviews = Array.isArray(t.reviews) ? t.reviews : [];
  const lastRevision = [...reviews].reverse().find((r) => r.decision === "revision");
  const canSubmitNow = canDeliver && ["Not Started", "In Progress", "Revision Needed"].includes(t.status);
  const decideBlock = t.status === "Pending Review" ? decisionBlockFor(t) : null;
  const canDecideNow = t.status === "Pending Review" && !decideBlock;
  // الموافقة الاستثنائية: تظهر فقط للمخوّلين وعلى المهام غير المعتمدة
  const canExceptional = !readOnly && canExceptionalApprove(viewer) && !isDone(t);
  async function doExceptional() {
    if (!canExceptional) return;
    const note = prompt("موافقة استثنائية: سيتم تخطي جميع الاعتمادات ونقل المهمة إلى الموافقة النهائية.\nملاحظة (اختياري):");
    if (note === null) return;
    try {
      await exceptionalApprove(t, chain, viewer?.name || "", note.trim());
      await afterDecision();
    } catch (e) {
      alert(`تعذّرت الموافقة الاستثنائية: ${e?.message || ""}`);
    }
  }
  const flowIdx = FLOW.indexOf(t.status === "Revision Needed" ? "In Progress" : t.status);

  return (
    <div className="drawer-wrap" onMouseDown={onClose}>
      <div className="drawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div className="top">
            <span className="pill">{t.project || "بدون مشروع"}</span>
            {t.activity && <span className="pill">{t.activity}</span>}
            {amalOn && (
              <button className="amal-ask-btn" type="button" onClick={() => window.dispatchEvent(new CustomEvent("amal:ask", { detail: { task: t } }))} title="أمل تلخّص لك المهمة وآخر النقاش">
                <img src="/amal/amal-face.webp" alt="" /> اسألي أمل
              </button>
            )}
            <button className="chat-jump" type="button" onClick={() => chatRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })} title="الانتقال إلى شات الملاحظات">
              <Icon name="chat" size={15} /> الشات{chatCount > 0 && <span className="n">{chatCount}</span>}
            </button>
            <button className="x" onClick={onClose} title="إغلاق"><Icon name="close" size={16} /></button>
          </div>
          <h3>{t.task}</h3>
          <div className="drawer-badges">
            <Badge map={PRIORITY_META} value={t.priority} />
            <Badge map={STATUS_META} value={t.status} />
            <Badge map={HEALTH_META} value={t.health} />
            {t.on_hold && <span className="badge" style={{ background: "#fbf0de", color: "#b45309" }}><span className="dot" style={{ background: "#b45309" }} />معلّقة</span>}
            {overdue && <span className="badge" style={{ background: "#fdeceb", color: "#e0574e" }}><span className="dot" style={{ background: "#e0574e" }} />متأخرة</span>}
          </div>
        </div>

        <div className="drawer-body">
          {/* ===== دورة العمل والاعتماد ===== */}
          <div className="d-section" style={{ marginTop: 0 }}><span className="st-ic"><Icon name="check" size={15} /></span>دورة العمل والاعتماد</div>
          <div className="wf-steps">
            {FLOW.map((k, i) => {
              const m = STATUS_META[k];
              const state = t.status === "Revision Needed" && k === "In Progress" ? "rev" : i < flowIdx ? "done" : i === flowIdx ? "cur" : "";
              return (
                <div key={k} className={`wf-step ${state}`}>
                  <span className="wf-dot" style={state === "cur" ? { background: m.color, borderColor: m.color } : state === "rev" ? { background: "#d97706", borderColor: "#d97706" } : undefined}>
                    {state === "done" ? "✓" : i + 1}
                  </span>
                  <span className="wf-lbl">{state === "rev" ? "مطلوب تعديل" : m.ar}</span>
                </div>
              );
            })}
          </div>

          {t.status === "Revision Needed" && lastRevision && (
            <div className="wf-alert warn">
              <b>مطلوب تعديل</b> — {lastRevision.by || "سيم"} · {fmtAt(lastRevision.at)}
              {lastRevision.note && <div style={{ marginTop: 4 }}>{lastRevision.note}</div>}
            </div>
          )}

          <div className="wf-stamps">
            <div className={`wf-stamp ${t.ready_at ? "on" : ""}`}>
              <small>جاهزية التسليم — ڤيوليت</small>
              <b>{t.ready_at ? `${t.ready_by || "—"} · ${fmtAt(t.ready_at)}` : "لم يُسلَّم بعد"}</b>
            </div>
            <div className={`wf-stamp ${t.status === "Approved" ? "on ok" : ""}`}>
              <small>اعتماد سيم</small>
              <b>{t.status === "Approved" ? `${t.reviewed_by || "—"} · ${fmtAt(t.reviewed_at)}` : t.status === "Pending Review" ? "بانتظار القرار" : "—"}</b>
              {t.status === "Approved" && t.review_note ? <span className="muted" style={{ fontSize: 12 }}>{t.review_note}</span> : null}
            </div>
          </div>

          {(canSubmitNow || canDecideNow) && (
            <div className="wf-actions">
              {canSubmitNow && (
                <button className="btn primary" type="button" onClick={() => setDialog("submit")}>
                  <Icon name="arrow" size={15} /> {t.status === "Revision Needed" ? "تم التعديل — إعادة الإرسال لسيم" : "جاهز للتسليم — إرسال لمراجعة سيم"}
                </button>
              )}
              {canDecideNow && (
                <>
                  <button className="btn primary" type="button" onClick={() => setDialog("approve")}><Icon name="check" size={15} /> اعتماد</button>
                  <button className="btn" type="button" style={{ color: "#b45309" }} onClick={() => setDialog("revision")}>طلب تعديل</button>
                </>
              )}
            </div>
          )}

          {canExceptional && (
            <div className="wf-actions" style={{ borderTop: "1px dashed #0d9488", paddingTop: 10 }}>
              <button className="btn" type="button" style={{ background: "#0d9488", color: "#fff", borderColor: "#0d9488" }} onClick={doExceptional}
                title="تنهي جميع الاعتمادات وتنقل المهمة مباشرة إلى الموافقة النهائية">
                <Icon name="check" size={15} /> موافقة استثنائية
              </button>
              <small className="muted">تخطي جميع الاعتمادات نهائياً — متاحة لك فقط</small>
            </div>
          )}

          {decideBlock && perms.abilities.approve && (
            <div className="rv-behalf" style={{ marginTop: 10 }}>{decideBlock}</div>
          )}

          {reviews.length > 0 && (
            <details className="wf-history">
              <summary>سجل الحركات والاعتماد ({reviews.length})</summary>
              {[...reviews].reverse().map((r, i) => {
                const m = REVIEW_META[r.decision] || REVIEW_META.submitted;
                return (
                  <div className="wf-h-row" key={i}>
                    <span className="dot" style={{ background: m.color }} />
                    <div>
                      <b style={{ color: m.color }}>{m.past}</b> — {r.by || "—"} <small className="muted">· {fmtAt(r.at)}</small>
                      {r.note && <div className="muted" style={{ fontSize: 12.5 }}>{r.note}</div>}
                    </div>
                  </div>
                );
              })}
            </details>
          )}

          {/* ===== التعليق / التأخير ===== */}
          {(t.on_hold || overdue) && (
            <div className="wf-alert danger">
              <b>{t.on_hold ? "المهمة معلّقة" : "المهمة متأخرة عن موعدها"}</b>
              <div className="wf-hold">
                <span><small>السبب</small>{t.blocker || "لم يُذكر — حدّده من «تعديل»"}</span>
                <span><small>الجهة المطلوب منها الإجراء</small>{t.waiting_on || "—"}</span>
                <span><small>موعد المعالجة</small>{t.resolve_date || "—"}</span>
              </div>
            </div>
          )}

          <div className="d-section"><span className="st-ic"><Icon name="arrow" size={15} /></span>سير عمل المهمة</div>
          <div className="holder-box">
            <Icon name="pin" size={17} />
            <span>حالياً عند: <b>{holder}</b></span>
            {recall.can && !recalling && (
              <button className="btn sm" type="button" style={{ color: "#0891b2", borderColor: "#0891b255" }} onClick={() => setRecalling(true)}
                title="ترجع المهمة لعندك عشان تعدّل عليها، وتنسجل في حركات المهمة">
                <Icon name="arrow" size={14} /> سحب المهمة لعندي للتعديل
              </button>
            )}
            {prog && (
              <span className="pill" style={{ marginInlineStart: "auto", color: prog.rejected ? "#dc2626" : prog.complete ? "#16a34a" : "var(--primary)", borderColor: "transparent", background: prog.rejected ? "#fdecec" : prog.complete ? "#e6f5ec" : "var(--primary-soft)" }}>
                {prog.rejected ? "متوقفة (رفض)" : `${prog.done}/${prog.total} مكتملة`}
              </span>
            )}
          </div>

          {recalling && recall.can && (
            <div className="wf-alert" style={{ background: "#e3f4f8", borderColor: "#0891b244", color: "#0e5a6e", marginTop: 10 }}>
              <b>سحب المهمة من «{recall.from}» لعندك</b>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>
                {t.status === "Pending Review" ? "بيُسحب التسليم من المراجعة وترجع المهمة «قيد التنفيذ». " : ""}
                {chain.length ? "خطوتك في السلسلة ترجع «بانتظار» عشان تعيد إرسالها بعد التعديل. " : ""}
                تنسجل الحركة في سجل المهمة ويوصل إشعار لـ{recall.from}.
              </div>
              <div className="inline-form" style={{ marginTop: 8 }}>
                <input placeholder="السبب (اختياري) — مثلاً: نسيت أرفق الملف" value={recallNote} onChange={(e) => setRecallNote(e.target.value)} autoFocus />
                <button className="btn primary" type="button" onClick={doRecall} disabled={recallBusy}>{recallBusy ? "جاري السحب…" : "سحب وتعديل"}</button>
                <button className="btn ghost" type="button" onClick={() => { setRecalling(false); setRecallNote(""); }}>إلغاء</button>
              </div>
            </div>
          )}

          {chain.length > 0 ? (
            <div className="chain-view">
              {chain.map((s, i) => {
                const tm = CHAIN_TYPE_META[s.type] || CHAIN_TYPE_META.work;
                const isActive = i === activeIdx;
                const done = s.status === "done" || s.status === "approved";
                const rejected = s.status === "rejected";
                return (
                  <div className={`cv-step ${isActive ? "active" : ""} ${done ? "done" : ""} ${rejected ? "rej" : ""}`} key={i}>
                    <div className="cv-node">
                      <span className="cv-av" style={{ background: done ? "#16a34a" : rejected ? "#dc2626" : colorFor(s.person) }}>
                        {done ? "✓" : rejected ? "×" : i + 1}
                      </span>
                      {i < chain.length - 1 && <span className="cv-line" />}
                    </div>
                    <div className="cv-body">
                      <div className="cv-h">
                        <b>{s.person}</b>
                        <span className="cv-tag" style={{ background: tm.soft, color: tm.color }}>{tm.ar}</span>
                        {s.action && <span className="cv-act">{s.action}</span>}
                        {done && <span className="cv-st ok">{s.status === "approved" ? "معتمدة" : "منجزة"}</span>}
                        {rejected && <span className="cv-st no">مرفوضة</span>}
                        {isActive && !done && !rejected && <span className="cv-st cur">الدور الحالي</span>}
                      </div>
                      {s.at && (done || rejected) && (
                        <small className="cv-time">{new Date(s.at).toLocaleString("ar-SA-u-ca-gregory-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small>
                      )}
                      {s.by && (done || rejected) && s.by !== s.person && <small className="cv-time">بواسطة {s.by}</small>}
                      {!readOnly && isActive && !done && !rejected && !stepBlock(t, s, viewer, perms.abilities, canManage) && (
                        <div className="cv-actions">
                          {s.type === "approve" ? (
                            <>
                              <button className="btn sm primary" type="button" onClick={() => actStep(i, "approved")}>اعتماد</button>
                              <button className="btn sm danger" type="button" onClick={() => actStep(i, "rejected")}>رفض</button>
                            </>
                          ) : (
                            <button className="btn sm primary" type="button" onClick={() => actStep(i, "done")}>تم الإنجاز</button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <>
              {handoffs.length > 0 && (
                <div className="flow" style={{ marginTop: 12 }}>
                  {handoffs.map((h, i) => (
                    <div className="flow-item" key={i}>
                      <span className="flow-dot">{i + 1}</span>
                      <div className="flow-body">
                        <b>{h.from} ← {h.to}{h.kind === "recall" && <span className="pill" style={{ marginInlineStart: 6, color: "#0891b2", borderColor: "#0891b255" }}>سحب للتعديل</span>}</b>
                        <small>
                          {h.at ? new Date(h.at).toLocaleString("ar-SA-u-ca-gregory-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                          {h.note ? ` · ${h.note}` : ""}
                        </small>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!readOnly && (
                <div className="inline-form">
                  <select value={handTo} onChange={(e) => setHandTo(e.target.value)}>
                    <option value="">تحويل إلى…</option>
                    {users.map((u) => <option key={u.id} value={u.name}>{u.name}</option>)}
                    {["سيم برايم", "IT TEAM", "CONTENT"].map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                  <input placeholder="ملاحظة (اختياري)" value={handNote} onChange={(e) => setHandNote(e.target.value)} />
                  <button className="btn primary" type="button" onClick={doHandoff} disabled={!handTo}>تحويل</button>
                </div>
              )}
            </>
          )}

          <div className="d-section">التفاصيل الأساسية</div>
          <div className="detail-grid">
            <Field k="المخرج" v={val(t.deliverable)} />
            <Field k="المسؤول" v={val(t.assigned_to)} />
            <Field k="تاريخ الاستحقاق" v={val(t.due_date)} />
            <Field k="الجهة المطلوب منها الإجراء" v={val(t.waiting_on)} />
            <Field k="النشاط" v={val(t.activity)} />
            <Field k="نسبة الإنجاز" v={`${pct}%`} />
          </div>
          <div className="progress" style={{ marginTop: 10 }}><span style={{ width: `${pct}%`, background: pct === 100 ? "#16a34a" : "var(--primary)" }} /></div>

          {t.blocker && String(t.blocker).trim() && !t.on_hold && !overdue && (
            <>
              <div className="d-section"><span className="st-ic"><Icon name="alert" size={15} /></span>العائق / الخطر</div>
              <div className="detail-block warn">{t.blocker}</div>
            </>
          )}

          {t.notes && String(t.notes).trim() && (
            <>
              <div className="d-section">ملاحظات</div>
              <div className="detail-block">{t.notes}</div>
            </>
          )}

          {/* المرفقات (ملفات) */}
          <div className="d-section"><span className="st-ic"><Icon name="file" size={15} /></span>المرفقات ({taskFiles.length})</div>
          <div className="detail-block">
            {taskFiles.length === 0 ? <span className="muted">لا مرفقات بعد.</span> : taskFiles.map((f) => (
              <div className="file-line" key={f.id}>
                <span style={{ color: "var(--primary)", display: "inline-flex" }}><Icon name="file" size={15} /></span>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                <button className="btn sm" type="button" onClick={() => openFile(f)}>فتح</button>
                {!readOnly && <button className="btn sm ghost" type="button" onClick={() => removeFile(f)} title="حذف"><Icon name="close" size={14} /></button>}
              </div>
            ))}
            {!readOnly && (
              <label className="btn sm" style={{ marginTop: 10, cursor: "pointer", display: "inline-flex" }}>
                <Icon name="upload" size={14} /> {uploading ? "جاري الرفع…" : "رفع ملف"}
                <input type="file" hidden onChange={uploadFile} disabled={uploading} />
              </label>
            )}
          </div>

          {/* الروابط داخل المهمة */}
          <div className="d-section"><span className="st-ic"><Icon name="link" size={15} /></span>الروابط ({links.length})</div>
          <div className="detail-block">
            {links.length === 0 ? (
              <span className="muted">لا روابط بعد.</span>
            ) : (
              links.map((l, i) => (
                <div className="file-line" key={i}>
                  <span style={{ color: "var(--primary)", display: "inline-flex" }}><Icon name="link" size={15} /></span>
                  <a href={toHref(l.url) || l.url} target="_blank" rel="noopener noreferrer" style={{ flex: 1, minWidth: 0, color: "var(--primary)", fontWeight: 600 }}>
                    {l.label || l.url}
                  </a>
                  <span className="pill">{l.type}</span>
                  {!readOnly && (
                    <button className="btn sm ghost" type="button" onClick={() => removeLink(i)} title="حذف">
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </div>
              ))
            )}
            {!readOnly && (
              <div className="inline-form" style={{ marginTop: 10 }}>
                <select value={newLink.type} onChange={(e) => setNewLink({ ...newLink, type: e.target.value })} style={{ width: 110 }}>
                  {LINK_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
                <input placeholder="الوصف" value={newLink.label} onChange={(e) => setNewLink({ ...newLink, label: e.target.value })} />
                <input placeholder="https://…" value={newLink.url} onChange={(e) => setNewLink({ ...newLink, url: e.target.value })} />
                <button className="btn primary" type="button" onClick={addLink} disabled={!newLink.url.trim()}>إضافة</button>
              </div>
            )}
          </div>

          <div className="d-section"><span className="st-ic"><Icon name="file" size={15} /></span>ملفات المشروع ({files.length})</div>
          <div className="detail-block">
            {files.length === 0 ? (
              <span className="muted">لا ملفات مرتبطة بمشروع {t.project}.</span>
            ) : (
              files.map((f) => (
                <div className="file-line" key={f.id}>
                  <span style={{ color: "var(--muted)", display: "inline-flex" }}><Icon name={f.kind === "link" ? "link" : f.kind === "drive" ? "folder" : "file"} size={15} /></span>
                  <span style={{ flex: 1, minWidth: 0 }}>{f.name}</span>
                  {f.category && <span className="pill">{f.category}</span>}
                </div>
              ))
            )}
          </div>

          {/* شات الملاحظات والتواصل حول المهمة */}
          <div className="d-section" ref={chatRef} style={{ scrollMarginTop: 16 }}><span className="st-ic"><Icon name="chat" size={15} /></span>شات الملاحظات</div>
          <TaskChat task={t} onCount={setChatCount} />
        </div>

        {!readOnly && (
          <div className="drawer-foot">
            <button className="btn primary" onClick={() => onEdit(t)}><Icon name="edit" size={16} /> تعديل</button>
            <button className="btn danger" onClick={() => onDelete(t)}><Icon name="trash" size={16} /> حذف</button>
            <button className="btn ghost" style={{ marginInlineStart: "auto" }} onClick={onClose}>إغلاق</button>
          </div>
        )}
      </div>
      {dialog && <ReviewDialog task={t} mode={dialog} onClose={() => setDialog(null)} onDone={afterDecision} />}
    </div>
  );
}

function Field({ k, v }) {
  return (
    <div className="detail-field">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}
