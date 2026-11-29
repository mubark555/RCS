"use client";

// «تخصيص النظام» ← فهرس الأرشيف: رموز المشاريع في رقم الأرشفة + مزامنة الفهرس واسترجاع الملفات القديمة
import { useEffect, useMemo, useRef, useState } from "react";
import { useRole } from "@/components/RoleProvider";
import { appSettings, isCloud } from "@/lib/store";
import Icon from "@/components/Icon";
import { DATE_LOCALE } from "@/lib/constants";
import { projectCodeTable, isValidCode, formatArchiveCode, CATEGORY_CODES, normName, SOURCES } from "@/lib/archiveIndex.mjs";
import { PHASE_LABELS } from "@/lib/archiveSync.mjs";
import { syncCall, archiveIndexCall } from "@/lib/archiveIndexClient";
import { previousMonth } from "@/lib/archiveMonthly.mjs";

const fmt = (iso) => (iso ? new Date(iso).toLocaleString(DATE_LOCALE, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

export default function ArchiveIndexSettings() {
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="section-title"><span>فهرس الأرشيف</span></div>
      <p className="muted" style={{ fontSize: 13, margin: "0 0 14px" }}>
        كل ملف يُرفع في النظام ياخذ رقم أرشفة ثابت بالصيغة <code>GCC-رمز المشروع-رمز التصنيف-السنة-التسلسل</code>،
        مثل <code>GCC-HOM-DSN-2026-0042</code>. الرقم ما يتغير أبداً بعد توليده.
      </p>
      <ProjectCodes />
      <SyncPanel />
      <MonthlyPanel />
    </div>
  );
}

function ProjectCodes() {
  const { projects } = useRole();
  const [overrides, setOverrides] = useState({});
  const [draft, setDraft] = useState({});
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    appSettings.get("archive_codes").then((v) => setOverrides(v?.projects && typeof v.projects === "object" ? v.projects : {})).catch(() => {});
  }, []);

  const rows = useMemo(
    () => projectCodeTable((projects || []).map((p) => p.name), overrides).filter((r) => r.name !== "بدون مشروع"),
    [projects, overrides]
  );
  const valueOf = (name, code) => (name in draft ? draft[name] : code);
  const bad = rows.filter((r) => { const c = String(valueOf(r.name, r.code)).toUpperCase(); return !isValidCode(c) || c === "GEN"; });
  const dups = (() => {
    const seen = {};
    for (const r of rows) { const c = String(valueOf(r.name, r.code)).toUpperCase(); (seen[c] ||= []).push(r.name); }
    return Object.entries(seen).filter(([, ns]) => ns.length > 1);
  })();

  async function save() {
    if (bad.length) return;
    setSaving(true);
    try {
      const next = { ...overrides };
      for (const r of rows) {
        const c = String(valueOf(r.name, r.code)).trim().toUpperCase();
        // نحذف أي تخصيص قديم لنفس المشروع باسم مكتوب بطريقة مختلفة
        for (const k of Object.keys(next)) if (normName(k) === normName(r.name) && k !== r.name) delete next[k];
        next[r.name] = c;
      }
      await appSettings.set("archive_codes", { projects: next });
      setOverrides(next);
      setDraft({});
      setSaved("تم الحفظ — الرموز الجديدة تنطبق على الملفات اللي تُرفع من الحين، والأرقام القديمة تبقى كما هي.");
    } catch (e) {
      setSaved(`تعذّر الحفظ: ${e?.message || e}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>رموز المشاريع</div>
      <div className="aix-codes">
        {rows.map((r) => {
          const v = String(valueOf(r.name, r.code));
          const ok = isValidCode(v.toUpperCase());
          return (
            <label key={r.name} className="aix-code">
              <span title={r.name}>{r.name}</span>
              <input
                value={v}
                maxLength={5}
                dir="ltr"
                style={ok && v.toUpperCase() !== "GEN" ? undefined : { borderColor: "var(--primary-2)" }}
                onChange={(e) => { setDraft((d) => ({ ...d, [r.name]: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })); setSaved(""); }}
              />
            </label>
          );
        })}
        <label className="aix-code">
          <span>بدون مشروع</span>
          <input value="GEN" disabled dir="ltr" />
        </label>
      </div>
      <p className="muted" style={{ fontSize: 12, margin: "8px 0" }}>
        الرمز من 2 إلى 5 أحرف لاتينية كبيرة أو أرقام. أي مشروع جديد ياخذ تلقائياً أول 3 أحرف لاتينية من اسمه.
        مثال: {formatArchiveCode({ project: rows[0]?.name || "Homera", category: "تصاميم", year: new Date().getFullYear(), seq: 42, overrides: { ...overrides, ...draft } })}
      </p>
      {dups.length > 0 && (
        <div className="aix-warn"><Icon name="alert" size={14} /> تنبيه — نفس الرمز لأكثر من مشروع (الأرقام تبقى فريدة، لكن يصعب تمييز المشروع من الرقم): {dups.map(([c, ns]) => `${c} (${ns.join("، ")})`).join(" · ")}</div>
      )}
      {bad.length > 0 && (
        <div className="aix-warn"><Icon name="alert" size={14} /> رمز غير صالح: {bad.map((r) => r.name).join("، ")} — من 2 إلى 5 أحرف لاتينية أو أرقام، و GEN محجوز لـ«بدون مشروع».</div>
      )}
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn primary" disabled={saving || bad.length > 0} onClick={save}>{saving ? "جارٍ الحفظ…" : "حفظ الرموز"}</button>
        {saved && <span className="muted" style={{ fontSize: 12.5 }}>{saved}</span>}
      </div>
      <details style={{ marginTop: 10 }}>
        <summary className="muted" style={{ cursor: "pointer", fontSize: 12.5 }}>رموز التصنيفات (ثابتة)</summary>
        <div className="aix-codes" style={{ marginTop: 8 }}>
          {Object.entries(CATEGORY_CODES).map(([c, code]) => (
            <span key={c} className="aix-code ro"><span>{c}</span><b dir="ltr">{code}</b></span>
          ))}
        </div>
      </details>
    </div>
  );
}

function SyncPanel() {
  const [status, setStatus] = useState(null); // { configured, run, last, busy }
  const [error, setError] = useState("");
  const [keyMissing, setKeyMissing] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const stop = useRef(false);

  useEffect(() => {
    if (!isCloud) return;
    syncCall("status").then(setStatus).catch((e) => { setError(e.message); setKeyMissing(e.code === "service_key_missing"); });
    return () => { stop.current = true; };
  }, []);

  async function start(restart = false) {
    setRunning(true); setError(""); stop.current = false;
    let action = restart ? "restart" : "step";
    try {
      for (let i = 0; i < 500 && !stop.current; i++) {
        const r = await syncCall(action);
        action = "step";
        if (r.busy) { setError("فيه مزامنة شغّالة الحين من جلسة ثانية — انتظر دقيقة وحاول مرة ثانية."); break; }
        if (r.done) { setStatus((s) => ({ ...(s || {}), run: null, last: r.last })); setProgress(null); break; }
        setProgress(r.run);
      }
    } catch (e) {
      setError(e.message);
      setKeyMissing(e.code === "service_key_missing");
    } finally {
      setRunning(false);
    }
  }

  if (!isCloud) {
    return <p className="muted" style={{ fontSize: 12.5 }}>مزامنة الفهرس متاحة في الوضع السحابي (Supabase) فقط.</p>;
  }

  const last = status?.last;
  const pending = progress || status?.run;
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>مزامنة الفهرس واسترجاع الملفات القديمة</div>
      <p className="muted" style={{ fontSize: 12.5, margin: "0 0 10px" }}>
        تمر على كل ملفات النظام في كل المشاريع: مرفقات المهام وشاتها، ملفات المشاريع، المحادثات، روابط الاجتماعات والمحاضر،
        الفواتير، الروابط، وكامل شجرة Google Drive (بما فيها الملفات المرفوعة مباشرة من Drive)، وتسجّل الناقص بأرقام أرشفة
        وتعلّم «محذوف» على ما اختفى من مصدره. آمنة للتكرار، وتعمل بجلستك — لا تحتاج مفتاح الخدمة.
        الملفات الجديدة من أي مكان في النظام تدخل الفهرس تلقائياً، فهذي للتعبئة الأولى أو للمراجعة.
      </p>
      {keyMissing && <div className="aix-warn strong"><Icon name="alert" size={15} /> {error}</div>}
      {error && !keyMissing && <div className="aix-warn"><Icon name="alert" size={14} /> {error}</div>}

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn primary" disabled={running || keyMissing} onClick={() => start(false)}>
          <Icon name="refresh" size={15} /> {running ? "جارٍ المزامنة…" : pending ? "إكمال المزامنة" : "مزامنة الفهرس"}
        </button>
        {pending && !running && <button className="btn ghost" onClick={() => start(true)}>بدء من جديد</button>}
        {running && <button className="btn ghost" onClick={() => { stop.current = true; }}>إيقاف مؤقت</button>}
      </div>

      {pending && (
        <div className="aix-progress">
          <b>{running ? "جارٍ" : "متوقفة عند"}: {PHASE_LABELS[pending.phase] || pending.phase}</b>
          <span>فُحص {pending.stats?.scanned || 0} · جديد {pending.stats?.inserted || 0} · محدّث {pending.stats?.updated || 0} · أخطاء {pending.stats?.errors || 0}</span>
        </div>
      )}

      {last && (
        <div className="aix-summary">
          <div className="muted" style={{ fontSize: 12 }}>آخر مزامنة: {fmt(last.finished_at)}{last.by ? ` — بواسطة ${last.by}` : ""}</div>
          <div className="aix-stats">
            <Stat n={last.inserted} label="جديد" />
            <Stat n={last.updated} label="محدّث" />
            <Stat n={last.unchanged} label="بدون تغيير" />
            <Stat n={last.deleted} label="محذوف" />
            <Stat n={last.errors} label="أخطاء" tone={last.errors ? "bad" : ""} />
          </div>
          {last.drive_skipped && <div className="aix-warn"><Icon name="alert" size={14} /> تم تخطّي Google Drive: {last.drive_skipped}</div>}
          {last.by_source && Object.keys(last.by_source).length > 0 && (
            <div className="aix-bysrc">
              {Object.entries(last.by_source).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                <span key={k}>{SOURCES[k] || k}: <b>{Number(n).toLocaleString("en-US")}</b></span>
              ))}
              {last.total_active != null && <span>المجموع الفعّال في الفهرس: <b>{Number(last.total_active).toLocaleString("en-US")}</b></span>}
            </div>
          )}
          {last.drive_gone_skipped && <div className="muted" style={{ fontSize: 12 }}>{last.drive_gone_skipped}</div>}
          {last.drive_new?.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", fontSize: 12.5 }}>ملفات Drive جديدة ما كانت مسجّلة في الفهرس ({last.drive_new.length})</summary>
              <ul className="aix-list">{last.drive_new.slice(0, 100).map((r) => <li key={r.archive_code}><code dir="ltr">{r.archive_code}</code> {r.drive_path || r.name}</li>)}</ul>
            </details>
          )}
          {last.deleted_rows?.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", fontSize: 12.5 }}>تعلّمت «محذوف» لأنها اختفت من مصدرها ({last.deleted})</summary>
              <ul className="aix-list">{last.deleted_rows.map((r) => <li key={r.archive_code}><code dir="ltr">{r.archive_code}</code> {r.name}</li>)}</ul>
            </details>
          )}
          {last.error_samples?.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", fontSize: 12.5 }}>الأخطاء</summary>
              <ul className="aix-list">{last.error_samples.map((e, i) => <li key={i}>{e.source} / {e.source_ref}: {e.error}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ n, label, tone }) {
  return (
    <div className={`aix-stat ${tone || ""}`}>
      <b>{Number(n || 0).toLocaleString("en-US")}</b>
      <span>{label}</span>
    </div>
  );
}

// النسخة الشهرية التلقائية (إدارية كاملة) — لأصحاب المالية + تعديل التخصيص فقط
function MonthlyPanel() {
  const { can, canFinance } = useRole();
  const allowed = can("settings", "edit") && canFinance;
  const [st, setSt] = useState(null);
  const [error, setError] = useState("");
  const [month, setMonth] = useState(() => previousMonth(new Date()).key);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");

  const load = () => archiveIndexCall("monthly", { action: "status" }).then(setSt).catch((e) => setError(e.message));
  useEffect(() => { if (allowed && isCloud) load(); }, [allowed]);
  if (!allowed || !isCloud) return null;

  async function runNow() {
    setBusy(true); setResult(""); setError("");
    try {
      const r = await archiveIndexCall("monthly", { month });
      setResult(r.pending ? r.reason : r.skipped ? r.reason : `تم إنشاء ${r.file} (${r.rows} ملف) في Drive.${r.note ? ` ${r.note}` : ""}`);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const s = st?.state || {};
  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>النسخة الشهرية التلقائية</div>
      <p className="muted" style={{ fontSize: 12.5, margin: "0 0 10px" }}>
        أول كل شهر (بتوقيت الرياض) يزامن النظام الفهرس ويحفظ Excel إداري كامل للشهر السابق في Google Drive:
        <b> الأرشيف / فهارس شهرية</b>. هذا المجلد يظهر لأصحاب صلاحية المالية وتخصيص النظام فقط، ولا يدخل الفهرس.
      </p>
      {st && !st.cron && <div className="aix-warn"><Icon name="alert" size={14} /> CRON_SECRET غير مضاف في Vercel — التشغيل التلقائي متوقف (التشغيل اليدوي هنا يعمل).</div>}
      {s.last_error && <div className="aix-warn"><Icon name="alert" size={14} /> آخر خطأ: {s.last_error}</div>}
      {error && <div className="aix-warn"><Icon name="alert" size={14} /> {error}</div>}
      {s.pending_month && <div className="aix-progress"><b>بانتظار الإكمال: {s.pending_month}</b><span>المزامنة لم تكتمل — يكمل الكرون غداً.</span></div>}
      {s.file && (
        <div className="aix-summary">
          <div style={{ fontSize: 13 }}>
            آخر نسخة: <b dir="ltr">{s.done_month}</b> — {s.file.link ? <a href={s.file.link} target="_blank" rel="noreferrer">{s.file.name}</a> : s.file.name}
            {s.file.rows != null ? ` (${s.file.rows} ملف)` : ""} <span className="muted">— {fmt(s.file.at)}</span>
          </div>
          {s.history?.length > 1 && (
            <details>
              <summary style={{ cursor: "pointer", fontSize: 12.5 }}>النسخ السابقة ({s.history.length - 1})</summary>
              <ul className="aix-list">{s.history.slice(1).map((h) => <li key={h.id}>{h.link ? <a href={h.link} target="_blank" rel="noreferrer">{h.name}</a> : h.name} — {h.rows} ملف</li>)}</ul>
            </details>
          )}
        </div>
      )}
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
        <label className="aix-date"><span>الشهر</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button className="btn" disabled={busy || !month} onClick={runNow}>{busy ? "جارٍ الإنشاء…" : "إنشاء نسخة هذا الشهر الآن"}</button>
        {result && <span className="muted" style={{ fontSize: 12.5 }}>{result}</span>}
      </div>
    </div>
  );
}
