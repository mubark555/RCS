// بناء صفوف فهرس الأرشيف من مصادر النظام (دوال نقية — تُختبر بـ node --test).
// الرقم والرافع والسرية النهائية تُحدَّد في قاعدة البيانات (file_index_upsert)، وهذه البيانات الوصفية فقط.

// معرّف ملف Drive لصف files من نوع drive (path = 'drive:<id>')
export const driveIdOf = (f) => String(f?.path || "").replace(/^drive:/, "");

const isFinanceRow = (f) => /^(invoice|payment):/.test(f?.ref || "") || f?.category === "مالية" || f?.category === "فواتير";

// مصدر صف من جدول files حسب مكان رفعه
export function sourceOfFileRow(f) {
  if (f?.kind === "drive" && driveIdOf(f)) return "drive"; // رُفع إلى Drive من صفحة الفهرس
  if (isFinanceRow(f)) return "finance";
  if (f?.kind === "link") return "link";
  if (f?.task_id || f?.category === "مرفق مهمة") return "task_attachment";
  if (f?.category === "ملف مشروع") return "project_file";
  return "archive";
}

/**
 * صف الفهرس لملف/رابط من جدول files
 * @param {object} f  صف files (بعد الإدخال: فيه id)
 * @param {{taskTitle?:string, status?:string}} [opt]
 */
export function entryFromFileRow(f, opt = {}) {
  const source = sourceOfFileRow(f);
  const link = f.kind === "link";
  if (source === "drive") {
    const id = driveIdOf(f);
    return {
      source, source_ref: id, drive_file_id: id, name: f.name || "", mime: f.mime || "", size: Number(f.size) || 0,
      storage: "drive", url: f.url || "", project: f.project || "", category: f.category || "", note: f.note || "",
      ...(f.created_at ? { uploaded_at: f.created_at } : {}),
      ...(f.uploaded_by ? { uploaded_by_name: f.uploaded_by, uploaded_by_email: f.uploaded_by_email || "" } : {}),
      status: opt.status || "active",
    };
  }
  return {
    source,
    source_ref: String(f.id),
    name: f.name || "",
    mime: f.mime || "",
    size: Number(f.size) || 0,
    storage: link ? "external" : "supabase",
    storage_path: link ? "" : f.path || "",
    url: link ? f.url || "" : "",
    project: f.project || "",
    category: f.category || "",
    task_id: f.task_id || "",
    task_title: opt.taskTitle || (source === "task_attachment" ? f.note || "" : ""),
    note: [f.note, f.ref].filter(Boolean).join(" · "),
    ...(f.created_at ? { uploaded_at: f.created_at } : {}),
    ...(f.uploaded_by ? { uploaded_by_name: f.uploaded_by, uploaded_by_email: f.uploaded_by_email || "" } : {}),
    status: opt.status || "active",
  };
}

/**
 * صفوف الفهرس لمرفقات رسالة (شات مهمة task_comments أو محادثة chat_messages)
 * @param {"task_comment"|"chat"} source
 * @param {{id, attachments, created_at?, author?, author_role?}} msg
 * @param {{project?:string, task_id?:string, task_title?:string, channelLabel?:string, status?:string}} ctx
 */
export function entriesFromMessage(source, msg, ctx = {}) {
  const list = Array.isArray(msg?.attachments) ? msg.attachments : [];
  return list
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => a && (a.path || a.data_url || a.name))
    .map(({ a, i }) => ({
      source,
      source_ref: `${msg.id}#${i}`,
      name: a.name || "",
      mime: a.mime || "",
      size: Number(a.size) || 0,
      storage: "supabase",
      storage_path: a.path || "",
      project: ctx.project || "",
      category: "محادثة",
      task_id: ctx.task_id || "",
      task_title: ctx.task_title || "",
      note: ctx.channelLabel || "",
      ...(msg.created_at ? { uploaded_at: msg.created_at } : {}),
      ...(msg.author ? { uploaded_by_name: msg.author, uploaded_by_role: msg.author_role || "" } : {}),
      status: ctx.status || "active",
    }));
}

// نص سجل الأنشطة: «GCC-HOM-DSN-2026-0042 — logo.png»
export const activityLabel = (row) => [row?.archive_code, row?.name].filter(Boolean).join(" — ");
