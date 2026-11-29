// تجميع تنبيهات الاستحقاق في توست واحد بدل توست لكل بند (دالة نقية — تُختبر بـ node --test).
// مثال: «عندك 5 بانتظار اعتمادك و3 قرارات جديدة» — والبنود نفسها تبقى مسجّلة في الجرس.

export const ALERT_CATS = {
  review: { one: "بانتظار اعتمادك", many: "بانتظار اعتمادك" },
  decision: { one: "قرار جديد على تسليماتك", many: "قرارات جديدة على تسليماتك" },
  overdue: { one: "مهمة متأخرة", many: "مهام متأخرة" },
  soon: { one: "مهمة قريبة الاستحقاق", many: "مهام قريبة الاستحقاق" },
  meeting: { one: "اجتماع خلال 24 ساعة", many: "اجتماعات خلال 24 ساعة" },
  invoiceOverdue: { one: "فاتورة متأخرة السداد", many: "فواتير متأخرة السداد" },
  invoiceSoon: { one: "فاتورة مستحقة قريباً", many: "فواتير مستحقة قريباً" },
};
const ORDER = Object.keys(ALERT_CATS);

// «أ، ب و ج»
const joinAr = (parts) => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join("، ")} و${parts.at(-1)}`);

/**
 * @param {{cat: string, tone: string, message: string}[]} fresh  التنبيهات الجديدة فقط
 * @returns {{message: string, tone: string, count: number} | null}
 */
export function summarizeAlerts(fresh = []) {
  const list = (fresh || []).filter(Boolean);
  if (!list.length) return null;
  const tone = list.some((f) => f.tone === "danger") ? "danger" : list.every((f) => f.tone === "success") ? "success" : "info";
  if (list.length === 1) return { message: list[0].message, tone, count: 1 };
  const counts = {};
  for (const f of list) counts[f.cat] = (counts[f.cat] || 0) + 1;
  const parts = ORDER.filter((c) => counts[c]).map((c) => `${counts[c]} ${counts[c] === 1 ? ALERT_CATS[c].one : ALERT_CATS[c].many}`);
  const other = list.filter((f) => !ALERT_CATS[f.cat]).length;
  if (other) parts.push(`${other} ${other === 1 ? "تنبيه آخر" : "تنبيهات أخرى"}`);
  return { message: `عندك ${joinAr(parts)}`, tone, count: list.length };
}

// سجل «ما نُبّه عليه» لكل مستخدم: يُدمج المحلي مع المحفوظ سحابياً ويُقلَّم (الأحدث أولاً)
export function mergeAlerted(a = {}, b = {}, { now = Date.now(), maxAgeDays = 120, maxKeys = 1500 } = {}) {
  const out = {};
  for (const src of [a || {}, b || {}]) for (const [k, t] of Object.entries(src)) out[k] = Math.max(out[k] || 0, Number(t) || 0);
  const minT = now - maxAgeDays * 86400000;
  return Object.fromEntries(Object.entries(out).filter(([, t]) => t >= minT).sort((x, y) => y[1] - x[1]).slice(0, maxKeys));
}
