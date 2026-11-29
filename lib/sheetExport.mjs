// تصدير Excel بسيط من صفوف كائنات (بديل XLSX.utils.json_to_sheet + XLSX.writeFile) عبر exceljs.
// أُزيلت مكتبة xlsx@0.18.5 (ثغرات Prototype Pollution و ReDoS، والنسخة المصلّحة غير منشورة على npm).
// نفس السلوك: الأعمدة من مفاتيح الكائنات بترتيب ظهورها، والقيم كما هي (الأرقام تبقى أرقاماً).
// إضافات: الشيت من اليمين لليسار، صف العناوين عريض ومثبّت، وعرض أعمدة مناسب.

const INVALID_SHEET = /[\\/?*[\]:]/g;
const INVALID_FILE = /[\\/:*?"<>|]+/g;

// اسم شيت صالح في Excel: بلا \ / ? * [ ] : وبحد 31 حرفاً، وفريد داخل المصنّف
export function sheetName(name, used = new Set()) {
  const base = (String(name || "").replace(INVALID_SHEET, "-").trim() || "Sheet").slice(0, 31);
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) { const suf = ` (${i++})`; n = base.slice(0, 31 - suf.length) + suf; }
  used.add(n.toLowerCase());
  return n;
}

// اسم ملف صالح للتنزيل (الفترات مثل 2026/11 تحتوي «/»)
export const safeFileName = (name) => String(name || "export").replace(INVALID_FILE, "-").replace(/\s+/g, " ").trim() || "export";

// مفاتيح الأعمدة بترتيب أول ظهور (مثل json_to_sheet)
export function columnsOf(rows) {
  const keys = [];
  const seen = new Set();
  for (const r of rows || []) for (const k of Object.keys(r || {})) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  return keys;
}

const width = (v) => String(v ?? "").length;

/**
 * @param {typeof import("exceljs")} ExcelJS
 * @param {{name: string, rows: object[]}[]} sheets
 */
export function buildSimpleWorkbook(ExcelJS, sheets) {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const used = new Set();
  for (const s of sheets) {
    const rows = s.rows && s.rows.length ? s.rows : [{ "—": "لا بيانات" }];
    const keys = columnsOf(rows);
    const ws = wb.addWorksheet(sheetName(s.name, used), { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }] });
    ws.columns = keys.map((k) => ({
      header: k,
      key: k,
      width: Math.min(60, Math.max(10, width(k) + 2, ...rows.map((r) => width(r[k]) + 2))),
    }));
    for (const r of rows) ws.addRow(Object.fromEntries(keys.map((k) => [k, r[k] ?? null])));
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  }
  return wb;
}

// في المتصفح: يبني المصنّف ويُنزّله (exceljs يُحمَّل عند الضغط فقط)
export async function downloadSheets(fileName, sheets) {
  const { default: ExcelJS } = await import("exceljs");
  const buf = await buildSimpleWorkbook(ExcelJS, sheets).xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFileName(fileName).replace(/(\.xlsx)?$/i, ".xlsx");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
