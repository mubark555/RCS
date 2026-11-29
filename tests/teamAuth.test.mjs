import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCreate, missingAccounts, normEmail, MESSAGES } from "../lib/teamAuth.mjs";

test("نتيجة إنشاء حساب الدخول: جديد / موجود مسبقاً / خطأ", () => {
  assert.deepEqual(classifyCreate({ data: { user: { id: "u1" } }, error: null }), { status: "created", id: "u1" });
  assert.equal(classifyCreate({ data: { user: null }, error: { code: "email_exists", message: "A user with this email address has already been registered", status: 422 } }).status, "exists");
  assert.equal(classifyCreate({ error: { message: "A user with this email address has already been registered" } }).status, "exists");
  const e = classifyCreate({ error: { message: "Database error creating new user", status: 500 } });
  assert.equal(e.status, "error");
  assert.match(e.message, /Database error/);
});

test("الموظفون بلا حساب دخول (النشطون ولهم بريد فقط، والمطابقة بعد توحيد البريد)", () => {
  const users = [
    { id: 1, name: "لجين", email: "Lujain@SeemPrime.sa ", status: "active" },
    { id: 2, name: "جديد", email: "new@seemprime.sa", status: "active" },
    { id: 3, name: "موقوف", email: "old@seemprime.sa", status: "suspended" },
    { id: 4, name: "بلا بريد", email: "", status: "active" },
  ];
  assert.deepEqual(missingAccounts(users, ["lujain@seemprime.sa"]), [{ id: 2, name: "جديد", email: "new@seemprime.sa" }]);
  assert.equal(normEmail("‏A@B.co "), "a@b.co");
});

test("رسالة نقص مفتاح الخدمة تشرح المكان والبديل", () => {
  assert.match(MESSAGES.service_key_missing, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(MESSAGES.service_key_missing, /Invite user/);
});
