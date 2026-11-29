import { test } from "node:test";
import assert from "node:assert/strict";
import { previousMonth, monthRange, parseMonth, decide, monthRows, riyadhDay, pastGrace, MONTHLY_FOLDER } from "../lib/archiveMonthly.mjs";

test("الشهر السابق بتوقيت الرياض (حدود الشهر والسنة)", () => {
  // 1 ديسمبر 00:30 بالرياض = 30 نوفمبر 21:30 UTC → الشهر السابق نوفمبر
  const t = previousMonth(new Date("2026-11-30T21:30:00Z"));
  assert.equal(t.key, "2026-11");
  assert.equal(t.fileName, "فهرس-أرشيف-GCC-2026-11.xlsx");
  assert.equal(t.from, "2026-10-31T21:00:00.000Z"); // 1 نوفمبر 00:00 بالرياض
  assert.equal(t.to, "2026-11-30T20:59:59.999Z");
  assert.equal(t.toDate, "2026-11-30");
  assert.equal(previousMonth(new Date("2027-01-01T06:00:00Z")).key, "2026-12"); // يناير ← ديسمبر السنة الماضية
  assert.equal(monthRange(2028, 2).toDate, "2028-02-29");
  assert.equal(parseMonth("2026-13"), null);
  assert.equal(parseMonth("2026-03").key, "2026-03");
});

test("الكرون اليومي ينفّذ أول الشهر فقط، ويكمل لو ما اكتمل، ولا يكرر", () => {
  const day1 = new Date("2026-11-30T21:40:00Z"); // 1 ديسمبر بالرياض
  assert.equal(riyadhDay(day1), 1);
  assert.deepEqual([decide(day1, {}).run, decide(day1, {}).target.key], [true, "2026-11"]);
  assert.equal(decide(day1, { done_month: "2026-11" }).run, false); // موجودة مسبقاً
  const day2 = new Date("2026-12-02T00:40:00Z");
  assert.equal(decide(day2, {}).run, false);                          // ليس أول الشهر
  assert.equal(decide(day2, { pending_month: "2026-11" }).run, true); // إكمال
  assert.equal(decide(day2, { pending_month: "2026-10" }).run, false);
  assert.equal(decide(day2, {}, { month: "2026-05" }).target.key, "2026-05"); // تشغيل يدوي
  assert.equal(decide(day2, {}, { month: "x" }).run, false);
  assert.equal(pastGrace(day2), false);
  assert.equal(pastGrace(new Date("2026-12-04T00:40:00Z")), true);
});

test("صفوف الشهر: المرفوعة خلاله أو المحذوفة خلاله", () => {
  const t = monthRange(2026, 11);
  const rows = [
    { id: 1, uploaded_at: "2026-11-15T10:00:00Z", status: "active" },
    { id: 2, uploaded_at: "2026-10-31T20:59:00Z", status: "active" },                                  // 31 أكتوبر بالرياض
    { id: 3, uploaded_at: "2026-10-31T21:00:00Z", status: "active" },                                  // 1 نوفمبر 00:00 بالرياض
    { id: 4, uploaded_at: "2026-09-01T00:00:00Z", status: "deleted", deleted_at: "2026-11-02T00:00:00Z" }, // حُذف في نوفمبر
    { id: 5, uploaded_at: "2026-12-01T00:00:00Z", status: "active" },                                  // 1 ديسمبر 03:00 بالرياض
  ];
  assert.deepEqual(monthRows(rows, t).map((r) => r.id), [1, 3, 4]);
  assert.deepEqual(MONTHLY_FOLDER, ["الأرشيف", "فهارس شهرية"]);
});
