"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { filesStore, fileIndexStore, isCloud } from "@/lib/store";
import { useRole, useProjectNames } from "@/components/RoleProvider";
import { DATE_LOCALE } from "@/lib/constants";
import Modal from "@/components/Modal";
import Icon from "@/components/Icon";
import { SOURCES, CONFIDENTIALITY, STATUSES, UNKNOWN_UPLOADER } from "@/lib/archiveIndex.mjs";
import { visibleIndexRows, filterIndexRows, indexStats, missingFields, fmtBytes, filterOptions, permalink, EMPTY_FILTERS } from "@/lib/archiveView.mjs";

const CATEGORIES = ["عقود", "تصاميم", "عروض", "تقارير", "فواتير", "محاضر", "تسجيلات", "أخرى"];

// «فهرس الأرشيف»: سجل موحّد لكل ملف في GCC (مهما كان مصدره) برقم أرشفة ثابت.
// الرابط الدائم /archive?file=<id> يفتح الملف بعد التحقق من الدخول والصلاحية (يُستخدم في Excel).
export default function ArchivePage() {
  const { can, canFinance, canFinanceEdit, scopeProjects, ready } = useRole();
  const canEdit = can("archive", "edit");
  const [rows, setRows] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [f, setF] = useState(EMPTY_FILTERS);
  const [limit, setLimit] = useState(PAGE);
  const [modal, setModal] = useState(null); // 'upload' | 'link'
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState("");
  const [linkState, setLinkState] = useState(null); // { status: 'loading'|'error'|'opening', row?, msg?, url? }

  async function reload() {
    try {
      setRows(await fileIndexStore.list());
      setLoadErr("");
    } catch (e) {
      setRows([]);
      setLoadErr(/file_index|schema cache|does not exist/i.test(e?.message || "")
        ? "فهرس الأرشيف غير مفعّل في قاعدة البيانات بعد — شغّل supabase/migrations/2026-11-28-file-index.sql من Supabase."
        : `تعذّر تحميل الفهرس: ${e?.message || e}`);
    }
  }
  useEffect(() => { reload(); }, []);

  // الرابط الدائم: /archive?file=<id> — ننتظر تحميل صلاحيات المستخدم أولاً (قبلها القيم افتراضية)
  const linkHandled = useRef(false);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("file");
    if (!id) return;
    if (!ready) { setLinkState({ status: "loading" }); return; }
    if (linkHandled.current) return;
    linkHandled.current = true;
    setLinkState({ status: "loading" });
    (async () => {
      try {
        const row = await fileIndexStore.get(id);
        const allowed = row && visibleIndexRows([row], { scopeProjects, canFinance }).length === 1;
        if (!allowed) { setLinkState({ status: "error", msg: "الملف غير موجود، أو ما عندك صلاحية عليه." }); return; }
        if (row.status === "deleted") { setLinkState({ status: "error", row, msg: "هذا الملف محذوف من مصدره." }); return; }
        const url = await toNavigable(await fileIndexStore.openUrl(row));
        if (!url) { setLinkState({ status: "error", row, msg: "تعذّر الوصول لمحتوى الملف." }); return; }
        setLinkState({ status: "opening", row, url });
        window.location.assign(url);
      } catch (e) {
        setLinkState({ status: "error", msg: e?.message || "تعذّر فتح الملف." });
      }
    })();
  }, [ready, scopeProjects, canFinance]);

  const visible = useMemo(() => visibleIndexRows(rows || [], { scopeProjects, canFinance }), [rows, scopeProjects, canFinance]);
  const filtered = useMemo(() => filterIndexRows(visible, f), [visible, f]);
  const stats = useMemo(() => indexStats(visible), [visible]);
  const opts = useMemo(() => filterOptions(visible), [visible]);
  const set = (k) => (e) => { setF((s) => ({ ...s, [k]: e.target.value })); setLimit(PAGE); };
  const active = Object.keys(EMPTY_FILTERS).some((k) => f[k] !== EMPTY_FILTERS[k]);

  async function open(row) {
    setBusyId(row.id);
    const w = window.open("", "_blank"); // نفتح النافذة فوراً حتى لا يمنعها المتصفح
    try {
      const url = await toNavigable(await fileIndexStore.openUrl(row));
      if (!url) throw new Error("تعذّر الوصول لمحتوى الملف.");
      if (w) w.location.href = url; else window.location.assign(url);
    } catch (e) {
      if (w) w.close();
      setToast(e?.message || "تعذّر فتح الملف.");
    } finally {
      setBusyId(null);
    }
  }

  async function copyLink(row) {
    const link = permalink(window.location.origin, row.id);
    try { await navigator.clipboard.writeText(link); setToast("تم نسخ الرابط الدائم للملف."); }
    catch { window.prompt("الرابط الدائم:", link); }
  }

  const canDelete = (row) => canEdit && row.status === "active" && FILES_SOURCES.includes(row.source) && (row.confidentiality !== "finance" || canFinanceEdit);

  async function del(row) {
    if (!confirm(`حذف الملف؟\n\n${row.archive_code}\n${row.name}\n\nيبقى في الفهرس بحالة «محذوف».`)) return;
    setBusyId(row.id);
    try {
      const rec = (await filesStore.list()).find((x) => String(x.id) === String(row.source_ref));
      if (rec) await filesStore.remove(rec);
      else await fileIndexStore.upsert({ source: row.source, source_ref: row.source_ref, status: "deleted" });
      await reload();
    } catch (e) {
      setToast(`تعذّر الحذف: ${e?.message || e}`);
    } finally {
      setBusyId(null);
    }
  }

  if (linkState) {
    return (
      <div className="card aix-permalink">
        {linkState.status === "loading" && <p>جارٍ التحقق من صلاحيتك على الملف…</p>}
        {linkState.status === "opening" && (
          <>
            <p>جارٍ فتح <b>{linkState.row.name}</b> <code dir="ltr">{linkState.row.archive_code}</code>…</p>
            <a className="btn primary" href={linkState.url}>فتح الملف</a>
          </>
        )}
        {linkState.status === "error" && (
          <>
            <p className="aix-warn"><Icon name="alert" size={15} /> {linkState.msg}</p>
            {linkState.row && <p className="muted"><code dir="ltr">{linkState.row.archive_code}</code> — {linkState.row.name}</p>}
          </>
        )}
        <button className="btn ghost" onClick={() => { window.history.replaceState(null, "", "/archive"); setLinkState(null); }}>عرض الفهرس</button>
      </div>
    );
  }

  if (!rows) return <div className="empty">جاري التحميل…</div>;

  return (
    <div>
      <div className="aix-head">
        <span className="pill" style={{ fontSize: 13, padding: "6px 12px" }}>{filtered.length.toLocaleString("en-US")} ملف</span>
        <div style={{ marginInlineStart: "auto" }} />
        {canEdit && <button className="btn ghost" onClick={() => setModal("link")}><Icon name="link" size={16} /> إضافة رابط</button>}
        {canEdit && <button className="btn primary" onClick={() => setModal("upload")}><Icon name="upload" size={16} /> رفع ملف</button>}
      </div>

      {loadErr && <div className="aix-warn strong"><Icon name="alert" size={15} /> {loadErr}</div>}
      {!isCloud && canEdit && (
        <div className="aix-warn">الوضع المحلي التجريبي: الملفات والفهرس محفوظة داخل متصفحك فقط.</div>
      )}

      <div className="fin-cards aix-cards">
        <StatCard ico="file" tone="blue" v={stats.total.toLocaleString("en-US")} k="إجمالي الملفات" />
        <StatCard ico="folder" tone="teal" v={fmtBytes(stats.size)} k="الحجم الكلي" />
        <StatCard ico="calendar" tone="amber" v={stats.thisMonth.toLocaleString("en-US")} k="ملفات هذا الشهر" />
        <StatCard ico="alert" tone="red" v={stats.incomplete.toLocaleString("en-US")} k="ناقصة البيانات"
          on={f.incomplete} onClick={() => { setF((s) => ({ ...s, incomplete: !s.incomplete, status: "active" })); setLimit(PAGE); }}
          title="بلا مشروع، أو بلا تصنيف، أو رافعها غير معروف — اضغط للفلترة" />
      </div>

      <div className="toolbar aix-filters">
        <input placeholder="بحث بالاسم أو رقم الأرشفة أو الملاحظة…" value={f.q} onChange={set("q")} style={{ minWidth: 240, flex: 1 }} />
        {scopeProjects?.length !== 1 && (
          <select value={f.project} onChange={set("project")}>
            <option value="">كل المشاريع</option>
            {opts.projects.map((p) => <option key={p} value={p}>{p}</option>)}
            {!scopeProjects && <option value="__none__">بدون مشروع</option>}
          </select>
        )}
        <select value={f.category} onChange={set("category")}>
          <option value="">كل التصنيفات</option>
          {opts.categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={f.source} onChange={set("source")}>
          <option value="">كل المصادر</option>
          {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={f.uploader} onChange={set("uploader")}>
          <option value="">كل الرافعين</option>
          {opts.uploaders.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
        <label className="aix-date"><span>من</span><input type="date" value={f.from} onChange={set("from")} /></label>
        <label className="aix-date"><span>إلى</span><input type="date" value={f.to} onChange={set("to")} /></label>
        <select value={f.status} onChange={set("status")}>
          <option value="active">فعّال</option>
          <option value="deleted">محذوف</option>
          <option value="all">الكل</option>
        </select>
        {active && <button className="btn sm ghost" onClick={() => { setF(EMPTY_FILTERS); setLimit(PAGE); }}>مسح الفلاتر</button>}
      </div>

      {filtered.length === 0 ? (
        <div className="empty">{visible.length ? "لا توجد ملفات تطابق الفلاتر." : "لا توجد ملفات في الفهرس بعد."}</div>
      ) : (
        <div className="card aix-tbl-wrap">
          <table className="aix-tbl">
            <thead>
              <tr>
                <th>رقم الأرشفة</th><th>الاسم</th><th>المشروع</th><th>التصنيف</th><th>المصدر</th><th>المهمة</th>
                <th>رفعه</th><th>تاريخ الرفع</th><th>الحجم</th><th>السرية</th><th>الحالة</th><th aria-label="إجراءات" />
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, limit).map((r) => {
                const miss = missingFields(r);
                return (
                  <tr key={r.id} className={r.status === "deleted" ? "del" : ""}>
                    <td><code dir="ltr" className="aix-code-cell">{r.archive_code}</code></td>
                    <td className="aix-name">
                      <span title={r.name}>{r.name}</span>
                      {r.drive_path && <small className="muted" title={r.drive_path}>{r.drive_path}</small>}
                      {r.note && <small className="muted" title={r.note}>{r.note}</small>}
                    </td>
                    <td>{r.project || <span className="aix-miss">بلا مشروع</span>}</td>
                    <td>{r.category && r.category !== "أخرى" ? r.category : <span className="aix-miss">{r.category || "بلا تصنيف"}</span>}</td>
                    <td>{SOURCES[r.source] || r.source}</td>
                    <td className="aix-task">{r.task_title || "—"}</td>
                    <td>{r.uploaded_by_name && r.uploaded_by_name !== UNKNOWN_UPLOADER ? r.uploaded_by_name : <span className="aix-miss">غير معروف</span>}</td>
                    <td className="nowrap">{fmtDate(r.uploaded_at)}</td>
                    <td className="nowrap" dir="ltr">{fmtBytes(r.size)}</td>
                    <td><span className={`aix-conf ${r.confidentiality}`}>{CONFIDENTIALITY[r.confidentiality] || r.confidentiality}</span></td>
                    <td>
                      <span className={`aix-st ${r.status}`}>{STATUSES[r.status] || r.status}</span>
                      {r.status === "deleted" && (r.deleted_by || r.deleted_at) && (
                        <small className="muted nowrap">{r.deleted_by}{r.deleted_at ? ` · ${fmtDate(r.deleted_at)}` : ""}</small>
                      )}
                      {r.status === "active" && miss.length > 0 && <small className="aix-miss" title={miss.join("، ")}>ناقص</small>}
                    </td>
                    <td className="aix-actions">
                      {r.status === "active" && <button className="btn sm" disabled={busyId === r.id} onClick={() => open(r)}>فتح</button>}
                      <button className="btn sm ghost icon" onClick={() => copyLink(r)} title="نسخ الرابط الدائم"><Icon name="link" size={14} /></button>
                      {canDelete(r) && <button className="btn sm danger icon" disabled={busyId === r.id} onClick={() => del(r)} title="حذف"><Icon name="trash" size={14} /></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filtered.length > limit && (
            <div style={{ textAlign: "center", padding: 12 }}>
              <button className="btn ghost" onClick={() => setLimit((l) => l + PAGE)}>عرض المزيد ({(filtered.length - limit).toLocaleString("en-US")} متبقي)</button>
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="aix-toast" role="status" onClick={() => setToast("")}>{toast}</div>
      )}

      {modal === "upload" && (
        <Modal title="رفع ملف جديد" onClose={() => setModal(null)}>
          <UploadForm onCancel={() => setModal(null)} onDone={async () => { setModal(null); await reload(); }} />
        </Modal>
      )}
      {modal === "link" && (
        <Modal title="إضافة رابط" onClose={() => setModal(null)}>
          <LinkForm onCancel={() => setModal(null)} onDone={async () => { setModal(null); await reload(); }} />
        </Modal>
      )}
    </div>
  );
}

const PAGE = 200;
// المصادر المحفوظة في جدول files (تُحذف من هنا). ملفات Drive من صفحة Drive، والمرفقات من الشات.
const FILES_SOURCES = ["archive", "link", "project_file", "task_attachment", "finance"];

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(DATE_LOCALE, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

// روابط data: لا تُفتح مباشرة في المتصفح (الوضع المحلي) — نحوّلها لرابط blob
async function toNavigable(url) {
  if (!url || !url.startsWith("data:")) return url;
  const blob = await (await fetch(url)).blob();
  return URL.createObjectURL(blob);
}

const TONES = { blue: ["#eaf1fd", "#2563eb"], teal: ["var(--teal-soft)", "var(--teal)"], amber: ["#fbf0de", "#c88a2e"], red: ["var(--primary-soft)", "var(--primary-2)"] };
function StatCard({ ico, tone, v, k, onClick, on, title }) {
  const [bg, fg] = TONES[tone] || TONES.blue;
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} className={`fin-card${onClick ? " aix-card-btn" : ""}${on ? " on" : ""}`} onClick={onClick} title={title}>
      <span className="fin-ic" style={{ background: bg, color: fg }}><Icon name={ico} size={22} /></span>
      <div><div className="v">{v}</div><div className="k">{k}</div></div>
    </Tag>
  );
}

function UploadForm({ onDone, onCancel }) {
  const projectNames = useProjectNames();
  const fileRef = useRef(null);
  const [meta, setMeta] = useState({ project: "", category: CATEGORIES[0], note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) { setErr("اختر ملفاً أولاً"); return; }
    setBusy(true); setErr("");
    try {
      await filesStore.upload(file, meta);
      await onDone();
    } catch (e2) {
      setErr("تعذّر الرفع: " + (e2?.message || e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label className="field"><span>الملف *</span><input type="file" ref={fileRef} /></label>
      <div className="form-grid">
        <label className="field"><span>المشروع</span>
          <select value={meta.project} onChange={(e) => setMeta({ ...meta, project: e.target.value })}>
            <option value="">—</option>
            {projectNames.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="field"><span>التصنيف</span>
          <select value={meta.category} onChange={(e) => setMeta({ ...meta, category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      </div>
      <label className="field"><span>ملاحظة</span><input value={meta.note} onChange={(e) => setMeta({ ...meta, note: e.target.value })} /></label>
      {err && <div style={{ color: "#cf4940", fontSize: 13, marginBottom: 10 }}>{err}</div>}
      <div className="modal-actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "جاري الرفع…" : "رفع"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}

function LinkForm({ onDone, onCancel }) {
  const projectNames = useProjectNames();
  const [f, setF] = useState({ name: "", url: "", project: "", category: "محاضر", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    if (!f.url.trim()) { setErr("أدخل الرابط"); return; }
    setBusy(true); setErr("");
    try {
      await filesStore.addLink(f);
      await onDone();
    } catch (e2) {
      setErr("خطأ: " + (e2?.message || e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label className="field"><span>الرابط *</span><input value={f.url} onChange={set("url")} placeholder="https://…" /></label>
      <label className="field"><span>الاسم / الوصف</span><input value={f.name} onChange={set("name")} placeholder="مثال: محضر اجتماع 20 يوليو" /></label>
      <div className="form-grid">
        <label className="field"><span>المشروع</span>
          <select value={f.project} onChange={set("project")}>
            <option value="">—</option>
            {projectNames.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="field"><span>التصنيف</span>
          <select value={f.category} onChange={set("category")}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      </div>
      {err && <div style={{ color: "#cf4940", fontSize: 13, marginBottom: 10 }}>{err}</div>}
      <div className="modal-actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "…" : "إضافة"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}
