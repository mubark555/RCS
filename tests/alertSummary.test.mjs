import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeAlerts, mergeAlerted } from "../lib/alertSummary.mjs";

const A = (cat, tone = "info", message = "x") => ({ cat, tone, message });

test("توست واحد مجمّع بدل توست لكل بند", () => {
  const s = summarizeAlerts([...Array(5)].map(() => A("review")).concat([A("decision", "success"), A("decision", "danger"), A("decision", "success")]));
  assert.equal(s.message, "عندك 5 بانتظار اعتمادك و3 قرارات جديدة على تسليماتك");
  assert.equal(s.count, 8);
  assert.equal(s.tone, "danger"); // يوجد «مطلوب تعديل»
});

test("صيغة المفرد والجمع والفاصلة العربية", () => {
  assert.equal(summarizeAlerts([A("overdue"), A("overdue"), A("meeting"), A("invoiceOverdue", "danger")]).message,
    "عندك 2 مهام متأخرة، 1 اجتماع خلال 24 ساعة و1 فاتورة متأخرة السداد");
  assert.equal(summarizeAlerts([A("soon"), A("other")]).message, "عندك 1 مهمة قريبة الاستحقاق و1 تنبيه آخر");
});

test("بند واحد يظهر بنصّه، ولا شيء = لا توست", () => {
  assert.deepEqual(summarizeAlerts([A("review", "info", "بانتظار اعتمادك: الشعار")]), { message: "بانتظار اعتمادك: الشعار", tone: "info", count: 1 });
  assert.equal(summarizeAlerts([]), null);
  assert.equal(summarizeAlerts([A("decision", "success"), A("decision", "success")]).tone, "success");
});

test("سجل التنبيهات: دمج الجهاز مع السحابة، وتقليم القديم والزائد", () => {
  const now = Date.parse("2026-11-29T00:00:00Z");
  const day = 86400000;
  const m = mergeAlerted({ a: now - day, b: now - 200 * day }, { a: now - 5 * day, c: now }, { now });
  assert.deepEqual(Object.keys(m), ["c", "a"]); // b أقدم من 120 يوماً
  assert.equal(m.a, now - day);
  const big = Object.fromEntries([...Array(10)].map((_, i) => [`k${i}`, now - i]));
  assert.equal(Object.keys(mergeAlerted(big, {}, { now, maxKeys: 3 })).length, 3);
});
