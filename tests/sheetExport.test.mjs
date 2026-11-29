import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { buildSimpleWorkbook, sheetName, safeFileName, columnsOf } from "../lib/sheetExport.mjs";

test("أسماء الشيتات صالحة لـ Excel وفريدة (≤31 حرفاً، بلا رموز ممنوعة)", () => {
  const used = new Set();
  assert.equal(sheetName("المتأخر وأسباب التعثر", used), "المتأخر وأسباب التعثر");
  assert.equal(sheetName("أ/ب:ج*د?[x]", used), "أ-ب-ج-د--x-");
  const long = "ا".repeat(40);
  assert.equal(sheetName(long, used).length, 31);
  assert.equal(sheetName(long, used), "ا".repeat(27) + " (2)");
  assert.equal(sheetName("", used), "Sheet");
});

test("اسم ملف التنزيل بلا رموز ممنوعة (الفترات فيها «/»)", () => {
  assert.equal(safeFileName("تقرير-شهري-نوفمبر 2026/11.xlsx"), "تقرير-شهري-نوفمبر 2026-11.xlsx");
  assert.equal(safeFileName(""), "export");
});

test("الأعمدة بترتيب أول ظهور مثل json_to_sheet", () => {
  assert.deepEqual(columnsOf([{ a: 1, b: 2 }, { c: 3, a: 4 }]), ["a", "b", "c"]);
});

test("المصنّف: نفس الأعمدة والقيم (الأرقام أرقام)، شيت فارغ = «لا بيانات»، RTL وعنوان مثبّت", async () => {
  const wb = buildSimpleWorkbook(ExcelJS, [
    { name: "الفواتير", rows: [{ "رقم الفاتورة": "INV-1", "المبلغ": 1500.5, "الحالة": "مدفوعة" }, { "رقم الفاتورة": "INV-2", "المبلغ": 200, "ملاحظات": "جزئي" }] },
    { name: "المنجز", rows: [] },
  ]);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await wb.xlsx.writeBuffer());
  const [inv, done] = back.worksheets;
  assert.equal(inv.name, "الفواتير");
  assert.deepEqual(inv.getRow(1).values.slice(1), ["رقم الفاتورة", "المبلغ", "الحالة", "ملاحظات"]);
  assert.deepEqual(inv.getRow(2).values.slice(1), ["INV-1", 1500.5, "مدفوعة"]);
  assert.equal(typeof inv.getRow(3).getCell(2).value, "number");
  assert.equal(inv.getRow(3).getCell(4).value, "جزئي");
  assert.equal(inv.views[0].rightToLeft, true);
  assert.equal(inv.views[0].state, "frozen");
  assert.equal(inv.getRow(1).font.bold, true);
  assert.deepEqual(done.getRow(1).values.slice(1), ["—"]);
  assert.deepEqual(done.getRow(2).values.slice(1), ["لا بيانات"]);
});
