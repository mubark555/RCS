"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { filesStore, fileIndexStore, activityStore, appSettings, isCloud } from "@/lib/store";
import { useRole, useProjectNames } from "@/components/RoleProvider";
import { DATE_LOCALE } from "@/lib/constants";
import Modal from "@/components/Modal";
import Icon from "@/components/Icon";
import { SOURCES, CONFIDENTIALITY, STATUSES, UNKNOWN_UPLOADER } from "@/lib/archiveIndex.mjs";
import { projectDriveTarget, uploadToProjectDrive } from "@/lib/driveUpload";
import { INDEX_CATEGORIES } from "@/lib/driveIndex.mjs";
import { autoTitle, autoTitleParts } from "@/lib/autoTitle.mjs";
import { driveReal } from "@/lib/driveClient";
import { visibleIndexRows, filterIndexRows, indexStats, missingFields, fmtBytes, filterOptions, permalink, EMPTY_FILTERS, annotateRows, isUntitled } from "@/lib/archiveView.mjs";

const CATEGORIES = INDEX_CATEGORIES;

// «فهرس الأرشيف»: سجل موحّد لكل ملف في GCC (مهما كان مصدره) برقم أرشفة ثابت.
// الرابط الدائم /archive?file=<id> يفتح الملف بعد التحقق من الدخول والصلاحية (يُستخدم في Excel).
export default function ArchivePage() {
  const { can, canFinance, canFinanceEdit, scopeProjects, ready, viewer, projects, role } = useRole();
  const canEdit = can("archive", "edit");
  const [rows, setRows] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [f, setF] = useState(EMPTY_FILTERS);
  const [limit, setLimit] = useState(PAGE);
  const [modal, setModal] = useState(null); // 'upload' | 'link'
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState("");
  const [exporting, setExporting] = useState(false);
  const [linkState, setLinkState] = useState(null); // { status: 'loading'|'error'|'opening', row?, msg?, url? }
  const [sel, setSel] = useState(() => new Set()); // معرّفات الصفوف المحددة للتعديل الجماعي
  const [bulkCat, setBulkCat] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [countWarn, setCountWarn] = useState("");

  async function reload() {
    try {
      const list = await fileIndexStore.list();
      setRows(list);
      setLoadErr("");
      // تحقق: كل الصفوف تحمّلت (لا حد 1000)
      fileIndexStore.count().then((n) => setCountWarn(n > list.length
        ? `تحمّل ${list.length.toLocaleString("en-US")} من ${n.toLocaleString("en-US")} ملف — حدّث الصفحة.` : "")).catch(() => {});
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

  // الاسم الواضح + ربط الملفات المرافقة (C3907M01.XML ← C3907.MP4) بعد تطبيق الصلاحيات
  const visible = useMemo(() => annotateRows(visibleIndexRows(rows || [], { scopeProjects, canFinance })), [rows, scopeProjects, canFinance]);
  const filtered = useMemo(() => filterIndexRows(visible, f), [visible, f]);
  const stats = useMemo(() => indexStats(visible), [visible]);
  const opts = useMemo(() => filterOptions(visible), [visible]);
  const set = (k) => (e) => { setF((s) => ({ ...s, [k]: e.target.value })); setLimit(PAGE); };
  const active = Object.keys(EMPTY_FILTERS).some((k) => f[k] !== EMPTY_FILTERS[k]);

  // التعديل الجماعي للتصنيف: على الصفوف المحددة الظاهرة بالفلاتر الحالية فقط
  const canBulk = canEdit;
  const filteredIds = useMemo(() => new Set(filtered.map((r) => String(r.id))), [filtered]);
  const selected = useMemo(() => [...sel].filter((id) => filteredIds.has(id)), [sel, filteredIds]);
  const shownIds = filtered.slice(0, limit).map((r) => String(r.id));
  const allShownSelected = shownIds.length > 0 && shownIds.every((id) => sel.has(id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleShown = () => setSel((s) => { const n = new Set(s); shownIds.forEach((id) => (allShownSelected ? n.delete(id) : n.add(id))); return n; });

  // ---------- التسمية السريعة من الصف ----------
  // الصلاحية: أعضاء الفريق (لا العميل) في مشاريعهم، حتى بصلاحية «اطلاع» على الأرشيف — نفس شرط file_index_set_title.
  // تعدّل الاسم الواضح فقط: لا يتغير اسم الملف في Drive ولا رقم الأرشفة.
  const canRename = (r) => role !== "client" && can("archive", "view") && r.status === "active" && !r.companion_of
    && (!scopeProjects || (r.project && scopeProjects.includes(r.project)))
    && (r.confidentiality !== "finance" || canFinance);
  const [editing, setEditing] = useState(null); // { id, draft }
  const doneEdit = useRef(false);

  function startEdit(r) {
    if (!canRename(r)) return;
    doneEdit.current = false;
    setEditing({ id: String(r.id), draft: r.title || r.title_full || r.display_title || "" }); // التلقائي (الكامل) كاقتراح يُعدَّل
  }
  async function saveTitle(id, draft) {
    const old = (rows || []).find((x) => String(x.id) === id);
    let t = String(draft || "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (!old) return;
    if (!old.title && (t === autoTitle(old) || t === autoTitleParts(old).full)) return; // قبِل الاقتراح كما هو: يبقى «تلقائي»
    if ((old.title || "") === t) return;
    setRows((rs) => rs.map((x) => (String(x.id) === id ? { ...x, title: t } : x))); // فوري، والحفظ بالخلفية
    try {
      await fileIndexStore.setTitle(id, t);
    } catch (e) {
      setRows((rs) => rs.map((x) => (String(x.id) === id ? { ...x, title: old.title || "" } : x)));
      setToast(/file_index_set_title|title/.test(e?.message || "") && /exist|schema cache|not find/i.test(e?.message || "")
        ? "التسمية تحتاج تشغيل supabase/migrations/2026-11-29-file-index-autofill.sql أولاً."
        : `تعذّر حفظ الاسم (${old.archive_code}): ${e?.message || e}`);
    }
  }
  // Enter: حفظ · Esc: إلغاء · Tab/↓: حفظ والانتقال للتالي · Shift+Tab/↑: للسابق
  function onEditKey(e, r) {
    const move = e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey) ? 1 : e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 0;
    if (e.key === "Escape") { e.preventDefault(); doneEdit.current = true; setEditing(null); return; }
    if (e.key === "Enter") { e.preventDefault(); doneEdit.current = true; saveTitle(String(r.id), editing.draft); setEditing(null); return; }
    if (!move) return;
    e.preventDefault();
    doneEdit.current = true;
    const list = filtered.slice(0, limit).filter(canRename);
    const i = list.findIndex((x) => String(x.id) === String(r.id));
    const nxt = list[i + move];
    saveTitle(String(r.id), editing.draft);
    if (nxt) { doneEdit.current = false; setEditing({ id: String(nxt.id), draft: nxt.title || nxt.title_full || nxt.display_title || "" }); }
    else setEditing(null);
  }
  function onEditBlur(r) {
    if (doneEdit.current) return;
    doneEdit.current = true;
    saveTitle(String(r.id), editing?.draft);
    setEditing(null);
  }

  async function applyBulk() {
    if (!bulkCat || !selected.length) return;
    if (!confirm(`تغيير تصنيف ${selected.length.toLocaleString("en-US")} ملف إلى «${bulkCat}»؟\n\nأرقام الأرشفة لا تتغير، والمزامنة لن تعيد تصنيفها لاحقاً.`)) return;
    setBulkBusy(true);
    try {
      const r = await fileIndexStore.setCategory(selected, bulkCat);
      setToast(`تم تعديل تصنيف ${Number(r.updated || 0).toLocaleString("en-US")} ملف إلى «${bulkCat}»${r.skipped ? ` (تخطّي ${r.skipped} بلا صلاحية)` : ""}.`);
      setSel(new Set()); setBulkCat("");
      await reload();
    } catch (e) {
      setToast(/file_index_set_category/.test(e?.message || "")
        ? "التعديل الجماعي يحتاج تشغيل supabase/migrations/2026-11-29-file-index-autofill.sql أولاً."
        : `تعذّر التعديل: ${e?.message || e}`);
    } finally {
      setBulkBusy(false);
    }
  }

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

  // تصدير Excel: نفس الصفوف المعروضة (الصلاحيات + الفلاتر الحالية) — exceljs يُحمَّل عند الضغط فقط
  // التصدير يشمل الملفات المرافقة أيضاً (ملفات حقيقية في Drive) حتى لو كانت مخفية في الجدول
  const exportRows = useMemo(() => (f.companions || f.naming ? filtered : filterIndexRows(visible, { ...f, companions: true })), [visible, filtered, f]);

  async function exportExcel() {
    const filtered = exportRows;
    if (!filtered.length) { setToast("ما فيه ملفات تطابق الفلاتر للتصدير."); return; }
    setExporting(true);
    try {
      const [{ default: ExcelJS }, X, codes, sync] = await Promise.all([
        import("exceljs"),
        import("@/lib/archiveExport.mjs"),
        appSettings.get("archive_codes").catch(() => null),
        appSettings.get("archive_sync").catch(() => null),
      ]);
      const model = X.buildExportModel(filtered, {
        filters: f,
        exportedBy: viewer?.name || "",
        now: new Date(),
        origin: window.location.origin,
        projectNames: (projects || []).map((p) => p.name),
        codeOverrides: codes?.projects || {},
        lastSync: sync?.last || null,
      });
      const wb = X.writeWorkbook(ExcelJS, model, themeFromCss());
      const buf = await wb.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = X.exportFileName(new Date());
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      activityStore.log({
        actor: viewer?.name || "", action: "export", entity: "فهرس الأرشيف",
        label: `Excel — ${filtered.length.toLocaleString("en-US")} ملف — ${X.filtersText(f)}`,
        details: { rows: filtered.length, filters: f },
      });
      setToast(`تم تصدير ${filtered.length.toLocaleString("en-US")} ملف إلى Excel.`);
    } catch (e) {
      setToast(`تعذّر التصدير: ${e?.message || e}`);
    } finally {
      setExporting(false);
    }
  }

  async function copyLink(row) {
    const link = permalink(window.location.origin, row.id);
    try { await navigator.clipboard.writeText(link); setToast("تم نسخ الرابط الدائم للملف."); }
    catch { window.prompt("الرابط الدائم:", link); }
  }

  const canDelete = (row) => row.status === "active" && (
    row.source === "drive" ? isCloud && can("drive", "edit")
      : canEdit && FILES_SOURCES.includes(row.source) && (row.confidentiality !== "finance" || canFinanceEdit));

  async function del(row) {
    if (!confirm(`حذف الملف؟\n\n${row.archive_code}\n${row.name}\n\nيبقى في الفهرس بحالة «محذوف».`)) return;
    setBusyId(row.id);
    try {
      if (row.source === "drive") {
        // ملف Drive: ينقل لسلة Drive (الخادم يعلّمه «محذوف» في الفهرس)، ويُحذف من صفحة المشروع إن رُفع من النظام
        const r = await driveReal.remove(row.source_ref);
        const rec = (await filesStore.list()).find((x) => x.kind === "drive" && x.path === `drive:${row.source_ref}`);
        if (rec) await filesStore.remove(rec);
        if (r?.index_warning) setToast(r.index_warning);
      } else {
        const rec = (await filesStore.list()).find((x) => String(x.id) === String(row.source_ref));
        if (rec) await filesStore.remove(rec);
        else await fileIndexStore.upsert({ source: row.source, source_ref: row.source_ref, status: "deleted" });
      }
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
        <button className="btn ghost" onClick={exportExcel} disabled={exporting || !filtered.length} title="تصدير الملفات المعروضة (بالفلاتر الحالية) إلى Excel">
          <Icon name="download" size={16} /> {exporting ? "جارٍ التصدير…" : "تصدير Excel"}
        </button>
        {canEdit && <button className="btn ghost" onClick={() => setModal("link")}><Icon name="link" size={16} /> إضافة رابط</button>}
        {canEdit && <button className="btn primary" onClick={() => setModal("upload")}><Icon name="upload" size={16} /> رفع ملف</button>}
      </div>

      {loadErr && <div className="aix-warn strong"><Icon name="alert" size={15} /> {loadErr}</div>}
      {countWarn && <div className="aix-warn"><Icon name="alert" size={14} /> {countWarn}</div>}
      {!isCloud && canEdit && (
        <div className="aix-warn">الوضع المحلي التجريبي: الملفات والفهرس محفوظة داخل متصفحك فقط.</div>
      )}

      <div className="fin-cards aix-cards">
        <StatCard ico="file" tone="blue" v={stats.total.toLocaleString("en-US")} k="إجمالي الملفات" />
        <StatCard ico="folder" tone="teal" v={fmtBytes(stats.size)} k="الحجم الكلي" />
        <StatCard ico="calendar" tone="amber" v={stats.thisMonth.toLocaleString("en-US")} k="ملفات هذا الشهر" />
        <StatCard ico="edit" tone="violet" v={stats.untitled.toLocaleString("en-US")} k="اسم تلقائي"
          on={f.naming === "auto"} onClick={() => { setF((s) => ({ ...s, naming: s.naming === "auto" ? "" : "auto", status: "active" })); setLimit(PAGE); }}
          title="ملفات اسمها الواضح مقترح تلقائياً ولم يسمّها موظف بعد — اضغط للفلترة ثم سمّها من الجدول" />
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
        <select value={f.naming} onChange={set("naming")} aria-label="الاسم الواضح">
          <option value="">كل الأسماء</option>
          <option value="auto">اسم تلقائي</option>
          <option value="named">مسمّى</option>
        </select>
        {stats.companions > 0 && (
          <label className="aix-check" title="ملفات الكاميرا المرافقة (XML/THM…) مربوطة بالفيديو وتأخذ اسمه">
            <input type="checkbox" checked={f.companions} onChange={(e) => { setF((s) => ({ ...s, companions: e.target.checked })); setLimit(PAGE); }} /> إظهار المرافقة ({stats.companions.toLocaleString("en-US")})
          </label>
        )}
        {active && <button className="btn sm ghost" onClick={() => { setF(EMPTY_FILTERS); setLimit(PAGE); }}>مسح الفلاتر</button>}
      </div>

      {canBulk && selected.length > 0 && (
        <div className="aix-bulk" role="region" aria-label="تعديل جماعي">
          <b>محدد {selected.length.toLocaleString("en-US")} ملف</b>
          {selected.length < filtered.length && (
            <button className="btn sm ghost" onClick={() => setSel(new Set(filtered.map((r) => String(r.id))))}>
              تحديد كل المطابقة للفلاتر ({filtered.length.toLocaleString("en-US")})
            </button>
          )}
          <span className="aix-bulk-sp" />
          <label className="aix-bulk-cat"><span>تغيير التصنيف إلى</span>
            <select value={bulkCat} onChange={(e) => setBulkCat(e.target.value)}>
              <option value="">اختر…</option>
              {CATEGORIES.filter((c) => canFinance || c !== "فواتير").map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <button className="btn sm primary" disabled={!bulkCat || bulkBusy} onClick={applyBulk}>{bulkBusy ? "جارٍ التطبيق…" : "تطبيق"}</button>
          <button className="btn sm ghost" onClick={() => setSel(new Set())}>إلغاء التحديد</button>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="empty">{visible.length ? "لا توجد ملفات تطابق الفلاتر." : "لا توجد ملفات في الفهرس بعد."}</div>
      ) : (
        <div className="card aix-tbl-wrap">
          <table className="aix-tbl">
            <thead>
              <tr>
                {canBulk && <th className="aix-chk"><input type="checkbox" aria-label="تحديد المعروض" checked={allShownSelected} onChange={toggleShown} /></th>}
                <th>رقم الأرشفة</th><th>الاسم الواضح</th><th>اسم الملف</th><th>المشروع</th><th>التصنيف</th><th>المصدر</th><th>المهمة</th>
                <th>رفعه</th><th>تاريخ الرفع</th><th>الحجم</th><th>السرية</th><th>الحالة</th><th aria-label="إجراءات" />
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, limit).map((r) => {
                const miss = missingFields(r);
                return (
                  <tr key={r.id} className={`${r.status === "deleted" ? "del" : ""}${sel.has(String(r.id)) ? " sel" : ""}`}>
                    {canBulk && <td className="aix-chk"><input type="checkbox" aria-label={`تحديد ${r.archive_code}`} checked={sel.has(String(r.id))} onChange={() => toggle(String(r.id))} /></td>}
                    <td><code dir="ltr" className="aix-code-cell">{r.archive_code}</code></td>
                    <td className="aix-title-cell">
                      {editing?.id === String(r.id) ? (
                        <input className="aix-title-in" autoFocus value={editing.draft} maxLength={200} dir="auto"
                          placeholder="اكتب اسماً واضحاً… (Enter حفظ · Esc إلغاء · Tab التالي)"
                          aria-label={`الاسم الواضح لـ ${r.name}`}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => setEditing((s) => ({ ...s, draft: e.target.value }))}
                          onKeyDown={(e) => onEditKey(e, r)} onBlur={() => onEditBlur(r)} />
                      ) : (
                        <div className="aix-title-row">
                          <span className={`aix-title ${r.title_kind}${canRename(r) ? " can" : ""}`} dir="rtl"
                            title={`${r.title_full || r.display_title}${r.title_kind === "auto" ? " — اسم تلقائي مقترح" : ""}${canRename(r) ? " (اضغط للتعديل)" : ""}`}
                            onClick={() => startEdit(r)}>{r.display_title}</span>
                          {canRename(r) && (
                            <button type="button" className="aix-pen" onClick={() => startEdit(r)} title="تسمية الملف" aria-label={`تسمية ${r.name}`}><Icon name="edit" size={13} /></button>
                          )}
                        </div>
                      )}
                      {editing?.id !== String(r.id) && (r.companion_of
                        ? <small className="aix-comp">مرافق لـ {r.companion_of.name} — يأخذ اسمه</small>
                        : r.title_kind === "auto" ? <small className="aix-kind auto">تلقائي</small> : <small className="aix-kind named">مسمّى</small>)}
                    </td>
                    <td className="aix-name">
                      <span title={r.name} dir="auto">{r.file_label || r.name}</span>
                      {r.file_label_sub && <small className="aix-link-sub">{r.file_label_sub} · {r.linked_drive?.archive_code}</small>}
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

// ألوان الهوية الفعلية من متغيرات CSS (تشمل اللون الأساسي المخصّص من «تخصيص النظام»)
function themeFromCss() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => {
    const x = cs.getPropertyValue(n).trim();
    if (/^#[0-9a-f]{6}$/i.test(x)) return x;
    if (/^#[0-9a-f]{3}$/i.test(x)) return `#${x.slice(1).split("").map((c) => c + c).join("")}`;
    return undefined;
  };
  return {
    primary: v("--primary"), primary2: v("--primary-2"), primarySoft: v("--primary-soft"), ink: v("--ink"), text2: v("--text-2"),
    muted: v("--muted"), surface2: v("--surface-2"), border: v("--border"), teal: v("--teal"), tealSoft: v("--teal-soft"),
  };
}

const TONES = { blue: ["#eaf1fd", "#2563eb"], teal: ["var(--teal-soft)", "var(--teal)"], amber: ["#fbf0de", "#c88a2e"], red: ["var(--primary-soft)", "var(--primary-2)"], violet: ["#f1ecfd", "#7c3aed"] };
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

// المشاريع التي يحق للمستخدم الرفع لها (نطاقه)، والمشروع إلزامي — لا ملفات معلّقة بلا مشروع
function useUploadProjects() {
  const projectNames = useProjectNames();
  const { scopeProjects } = useRole();
  return scopeProjects ? projectNames.filter((p) => scopeProjects.includes(p)) : projectNames;
}

function UploadForm({ onDone, onCancel }) {
  const projectNames = useUploadProjects();
  const { can } = useRole();
  const fileRef = useRef(null);
  const [meta, setMeta] = useState({ project: "", category: CATEGORIES[0], note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [drive, setDrive] = useState(null); // { ready, label } — وجهة الرفع في Google Drive

  // الرفع لمجلد المشروع في Drive إن كان مربوطاً ويملك المستخدم صلاحية الرفع فيه، وإلا تخزين النظام
  const canDrive = isCloud && can("drive", "edit");
  useEffect(() => {
    let live = true;
    if (!canDrive || !meta.project) { setDrive(null); return; }
    projectDriveTarget({ project: meta.project, category: meta.category })
      .then((t) => live && setDrive(t ? { ready: true, label: t.label } : { ready: false }))
      .catch(() => live && setDrive({ ready: false }));
    return () => { live = false; };
  }, [canDrive, meta.project, meta.category]);

  async function submit(e) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) { setErr("اختر ملفاً أولاً"); return; }
    if (!meta.project) { setErr("اختر المشروع — كل ملف لازم يكون تحت مشروع."); return; }
    setBusy(true); setErr("");
    try {
      if (drive?.ready) {
        const up = await uploadToProjectDrive(file, meta);
        if (!up?.id) throw new Error("تعذّر الرفع إلى Google Drive.");
        await filesStore.addDrive({ name: up.name || file.name, url: up.link, drive_file_id: up.id, size: file.size, mime: file.type || "", project: meta.project, category: meta.category, note: meta.note });
      } else {
        await filesStore.upload(file, meta);
      }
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
        <label className="field"><span>المشروع *</span>
          <select value={meta.project} onChange={(e) => setMeta({ ...meta, project: e.target.value })} required>
            <option value="" disabled>اختر المشروع…</option>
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
      {meta.project && (
        <div className="aix-dest">
          <Icon name="folder" size={14} />
          {drive?.ready
            ? <span>يُرفع إلى Google Drive: <b dir="auto">{drive.label}</b> — ويظهر في صفحة المشروع والفهرس.</span>
            : <span>يُحفظ في تخزين النظام تحت مشروع <b>{meta.project}</b> — ويظهر في صفحة المشروع والفهرس.{canDrive && drive && !drive.ready ? " (Google Drive غير مربوط)" : ""}</span>}
        </div>
      )}
      {err && <div style={{ color: "#cf4940", fontSize: 13, marginBottom: 10 }}>{err}</div>}
      <div className="modal-actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "جاري الرفع…" : "رفع"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}

function LinkForm({ onDone, onCancel }) {
  const projectNames = useUploadProjects();
  const [f, setF] = useState({ name: "", url: "", project: "", category: "محاضر", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    if (!f.url.trim()) { setErr("أدخل الرابط"); return; }
    if (!f.project) { setErr("اختر المشروع — كل رابط لازم يكون تحت مشروع."); return; }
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
        <label className="field"><span>المشروع *</span>
          <select value={f.project} onChange={set("project")} required>
            <option value="" disabled>اختر المشروع…</option>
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
