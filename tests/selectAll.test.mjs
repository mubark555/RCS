import { test } from "node:test";
import assert from "node:assert/strict";
import { selectAllRows } from "../lib/selectAll.mjs";

// عميل وهمي يحاكي PostgREST بحد 1000 صف للطلب
function fakeClient(rows, cap = 1000) {
  const calls = [];
  return {
    calls,
    from: () => {
      const q = { order: () => q, select: () => q, range: async (a, b) => { calls.push([a, b]); return { data: rows.slice(a, Math.min(b + 1, a + cap)), error: null }; } };
      return q;
    },
  };
}

test("يحمّل كل الصفوف فوق حد الألف (1,281 صف = طلبان)", async () => {
  const rows = Array.from({ length: 1281 }, (_, i) => ({ id: `r${i}` }));
  const c = fakeClient(rows);
  const out = await selectAllRows(c, "file_index", "uploaded_at");
  assert.equal(out.length, 1281);
  assert.deepEqual(c.calls, [[0, 999], [1000, 1999]]);
});

test("عدد مضاعف للألف بالضبط: صفحة أخيرة فاضية ثم يتوقف، ولا تكرار", async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ id: i }));
  const c = fakeClient(rows);
  assert.equal((await selectAllRows(c, "t", "x")).length, 2000);
  assert.equal(c.calls.length, 3);
});

test("الخطأ يظهر ولا يرجّع بيانات ناقصة بصمت", async () => {
  const c = { from: () => { const q = { order: () => q, select: () => q, range: async () => ({ data: null, error: new Error("boom") }) }; return q; } };
  await assert.rejects(selectAllRows(c, "t", "x"), /boom/);
});
