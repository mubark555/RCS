# تشغيل ملفات الحماية على قاعدة الإنتاج (vulet) — دليل التنفيذ

> **الوضع قبل التشغيل:** كل الجداول الـ 13 عليها سياسة `xxx_all` مفتوحة (`USING true` لـ `public`)، والتخزين عليه `archive_all`.
> أي شخص يملك المفتاح العام (موجود في كود الموقع) يقرأ ويكتب كل شيء: بريد المستخدمين، الفواتير، الإعدادات، قائمة الملفات.

هذا الدليل مجرَّب كاملاً على نسخة محلية مطابقة لوضع الإنتاج (نفس السياسات، 9 مدراء + 5 أعضاء، 21 حساب auth منها 7 بلا صف في `users`، وجداول نسخ احتياطية يدوية مثل `projects_backup_0927`):
بعد التشغيل لا يبقى مفتوحاً إلا قراءة `branding` (لشاشة الدخول)، والمدير والعضو يستخدمان النظام طبيعياً، والحسابات السبعة بلا مستخدم لا تصل لأي بيانات.

## قبل البدء
- خذ نسخة احتياطية: Supabase ← Database ← Backups (أو `pg_dump`).
- شغّل كل ملف كاملاً من **SQL Editor** (انسخ محتوى الملف كما هو ← Run)، **بالترتيب**، ثم استعلام التحقق بعده. لا تنتقل للخطوة التالية إن لم يطابق الناتج المتوقع.
- كل الملفات آمنة للتكرار. ملفا `security` و `role-permissions` و `security-hardening` في معاملة واحدة (إما يُطبَّق كاملاً أو لا شيء).
- المستخدمون المسجّلون حالياً يستمرون بلا انقطاع (الجلسات تُطابَق بالبريد).

## الترتيب

| # | الملف | ماذا يفعل |
|---|---|---|
| 0 | — | لقطة الوضع الحالي |
| 1 | `migrations/2026-11-security.sql` | يحذف السياسات المفتوحة (`xxx_all` و `archive_all`) ويقصر الوصول على الأعضاء الفعّالين، ويسحب صلاحيات المفتاح العام |
| 2 | `migrations/2026-11-activity.sql` | سجل الأنشطة (هوية المنفّذ من الخادم، للإضافة فقط) + جلسات الدخول |
| 3 | `migrations/2026-11-daily-attendance.sql` | جدول جلسات الحضور (موجود من الخطوة 2 — لا يغيّر شيئاً) |
| 4 | `migrations/2026-11-meeting-reminders.sql` | أعمدة بريد الاجتماعات ودالة حجز التذكير |
| 5 | `migrations/2026-11-role-permissions.sql` | الصلاحيات التفصيلية لكل دور (مطابقة لمصفوفة الواجهة) |
| 6 | `migrations/2026-11-exceptional-approval.sql` | الموافقة الاستثنائية (أمل فضل / حسن حمدي) |
| 7 | `migrations/2026-11-29-security-hardening.sql` | تصحيحات: لا قراءة مفتوحة لجلسات الدخول، صاحب الرسالة يحذفها، إغلاق جداول النسخ الاحتياطية `*_backup_*` |
| 8 | `migrations/2026-11-28-file-index.sql` | فهرس الأرشيف (من PR #45 — اختياري الآن، آمن قبل نشر كوده) |

> **لماذا هذا الترتيب؟** النسخة القديمة من `daily-attendance.sql` كانت تُنشئ `user_sessions_open_read` مفتوحة للجميع إن شُغّلت قبل `security.sql`، ولا يحذفها أي ملف بعدها.
> صُحّح الملف (لم يعد يُنشئها)، والخطوة 7 تحذفها إن وُجدت — لكن تشغيل `security` أولاً يبقى الأسلم.

---

### 0) قبل البدء
```sql
-- قبل البدء: الحالة الحالية (يجب: 13 سياسة xxx_all مفتوحة + archive_all)
select schemaname, tablename, policyname, cmd, roles, qual
from pg_policies where schemaname in ('public','storage') order by 1,2,3;
```
المتوقع: 14 صفاً (13 `xxx_all` + `archive_all`).

### 1) security
```sql
-- بعد security: لا سياسة مفتوحة (_all) ولا archive_all، ولكل جدول سياسة _members، و anon بلا صلاحيات
select
  (select count(*) from pg_policies where schemaname in ('public','storage') and policyname like '%\_all') as open_all_policies,   -- المتوقع 0
  (select count(*) from pg_policies where schemaname='public' and policyname like '%\_members') as members_policies,             -- المتوقع 13
  (select count(*) from pg_policies where schemaname='storage' and policyname='archive_members') as storage_members,             -- المتوقع 1
  (select count(*) from information_schema.role_table_grants where grantee='anon' and table_schema='public' and table_name <> 'app_settings') as anon_grants_except_settings, -- المتوقع 0، عدا 7 لكل جدول *_backup_* (تُغلق في الخطوة 7)
  (select public from storage.buckets where id='archive') as archive_public,                                                     -- المتوقع false
  to_regprocedure('public.is_member()') is not null as has_is_member;                                                           -- المتوقع true
```
المتوقع: `0 | 13 | 1 | 7×(عدد جداول *_backup_*) | false | true` — الصلاحيات المتبقية لـ `anon` هي على جداول النسخ الاحتياطية اليدوية (7 لكل جدول: في الإنتاج 14 = `projects_backup_0927` + `tasks_backup_0927`)، وتُغلق في الخطوة 7.
لمعرفتها قبل الخطوة 7:
```sql
select table_name, count(*) from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public' and table_name <> 'app_settings' group by 1;
```

**التراجع:** `migrations/2026-11-security-rollback.sql` — ⚠️ يعيد قاعدة البيانات مفتوحة كما كانت. للطوارئ فقط (مثلاً: لا أحد يستطيع الدخول).

### 2) activity
```sql
-- بعد activity: triggers سجل الأنشطة + جدول الجلسات بسياسة قراءة للأعضاء فقط
select
  (select count(*) from pg_trigger where tgrelid='public.activity'::regclass and tgname in ('activity_stamp','activity_append_only')) as activity_triggers, -- 2
  (select string_agg(policyname||':'||coalesce(qual,''), ', ') from pg_policies where tablename='user_sessions') as user_sessions_policies,          -- user_sessions_read:is_member()
  to_regprocedure('public.session_start(text)') is not null as has_session_start;                                                                  -- true
```
المتوقع: `2 | user_sessions_read:is_member() | true`

**التراجع:**
```sql
drop trigger if exists activity_stamp on public.activity;
drop trigger if exists activity_append_only on public.activity;
drop function if exists public.session_start(text);
drop function if exists public.session_ping(uuid, boolean);
drop function if exists public.activity_stamp();
drop function if exists public.activity_append_only();
-- الجدول user_sessions والأعمدة الإضافية في activity تبقى (بيانات)
```

### 3) daily-attendance
```sql
-- بعد daily-attendance: لا شيء جديد مفتوح (خصوصاً لا user_sessions_open_read)
select count(*) as open_session_policies from pg_policies where tablename='user_sessions' and (qual='true' or roles && array['public','anon']::name[]); -- 0
```
المتوقع: `0`

**التراجع:** لا شيء (الجدول من الخطوة 2 ويحمل سجل الدخول).

### 4) meeting-reminders
```sql
select to_regprocedure('public.claim_meeting_reminder(uuid,integer,integer[])') is not null as has_claim,                  -- true
       (select count(*) from information_schema.columns where table_name='meetings' and column_name in ('reminders','reminders_sent','mail_log','notify_attendees')) as new_cols; -- 4
```
المتوقع: `true | 4`

**التراجع:**
```sql
drop function if exists public.claim_meeting_reminder(uuid, int, int[]);
-- الأعمدة (notify_attendees, reminders, reminders_sent, mail_log) تبقى — إضافات غير ضارة
```

### 5) role-permissions
```sql
-- بعد role-permissions: سياسات تفصيلية بدل _members، وصلاحيات المستخدمين صحيحة
select
  (select count(*) from pg_policies where schemaname='public' and policyname like '%\_members') as members_policies_left, -- 0
  (select count(*) from pg_policies where schemaname='public' and policyname ~ '_(read|insert|update|delete)$') as fine_policies, -- 50 تقريباً
  (select count(*) from public.users u where coalesce(u.status,'active') <> 'suspended' and coalesce(trim(u.email),'') <> '') as active_with_email; -- 14
-- مستوى كل مستخدم على الأقسام الأساسية (شغّلها كاملة — تستخدم بريد كل مستخدم كجلسة مؤقتة)
select u.name, u.role,
  (select string_agg(s||'='||lvl, ' ') from (
     select s, (select public.perm_level(s) from (select set_config('request.jwt.claims', json_build_object('email', u.email, 'role','authenticated')::text, true)) x) lvl
     from unnest(array['tasks','meetings','archive','finance','settings']) s) z) as levels
from public.users u order by u.role, u.name;
```
المتوقع: `0 | 52 | 14`، والجدول الثاني: المدراء `tasks=2 meetings=2 archive=2 finance=2 settings=2`، والأعضاء `tasks=2 meetings=2 archive=2 finance=0 settings=0`
(إلا من خُصّصت له صلاحيات مختلفة من مصفوفة الصلاحيات).

**التراجع:** `migrations/2026-11-role-permissions-rollback.sql` — يعيد سياسة «الأعضاء الفعّالين» العامة (لا يفتح قاعدة البيانات).

### 6) exceptional-approval
```sql
select count(*) as exceptional_policy from pg_policies where tablename='tasks' and policyname='tasks_update_exceptional'; -- 1
```
المتوقع: `1`

**التراجع:**
```sql
drop policy if exists tasks_update_exceptional on public.tasks;
drop function if exists public.is_exceptional_approver();
```

### 7) security-hardening
```sql
select
  (select count(*) from pg_policies where schemaname in ('public','storage') and (qual='true' or roles && array['public','anon']::name[]) and policyname <> 'app_settings_branding_read') as open_policies, -- 0
  (select qual from pg_policies where tablename='chat_messages' and policyname='chat_messages_delete') as chat_delete_rule,   -- يحتوي my_names
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like '%\_backup\_%'
      and (not c.relrowsecurity or has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'))
  ) as open_backup_tables;                                                                                                 -- 0
```
المتوقع: `0 | (... my_names ...) | 0`

**التراجع:** `migrations/2026-11-29-security-hardening-rollback.sql` (يعيد الحذف للمدير فقط؛ لا يعيد السياسة المفتوحة).

### 8) file-index (اختياري — من PR #45)
```sql
select to_regclass('public.file_index') is not null as has_file_index,                                      -- true
       (select count(*) from pg_policies where tablename='file_index') as file_index_policies,               -- 1 (file_index_read)
       has_table_privilege('anon','public.file_index','SELECT') as anon_read,                               -- false
       (select count(*) from information_schema.columns where table_name='files' and column_name in ('uploaded_by','uploaded_by_email')) as files_new_cols; -- 2
```
المتوقع: `true | 1 | false | 2`

**التراجع:** `migrations/2026-11-28-file-index-rollback.sql` (⚠️ يحذف الفهرس وأرقام الأرشفة).

### الفحص النهائي
```sql
-- الفحص النهائي: كل السياسات التي تسمح لغير الأعضاء (يجب أن يبقى فقط branding للشاشة قبل الدخول)
select schemaname, tablename, policyname, roles, qual from pg_policies
where schemaname in ('public','storage') and (qual = 'true' or roles && array['public','anon']::name[]);
-- الجداول التي يملك عليها anon أي صلاحية (يجب: app_settings فقط، وتقرأ branding فقط عبر السياسة)
select table_name, string_agg(privilege_type, ',') from information_schema.role_table_grants
where grantee='anon' and table_schema='public' group by 1;
```
المتوقع: صف واحد فقط في الاستعلام الأول (`app_settings_branding_read`)، و `app_settings | SELECT` فقط في الثاني.

---

## بعد التشغيل — تجربة سريعة من الموقع
1. افتح الموقع في نافذة خاصة **بدون** تسجيل دخول: شاشة الدخول تظهر بالشعار والاسم (branding).
2. سجّل دخول بمدير: الرئيسية والمهام والمشاريع والمالية والفريق والتخصيص تعمل، والتعديل يعمل.
3. سجّل دخول بعضو: المهام والاجتماعات والمحادثات والأرشيف تعمل؛ المالية لا تظهر.
4. أرسل رسالة بمرفق في المحادثة كعضو ثم احذفها: تختفي ولا تعود بعد التحديث.
5. حاول طلب رمز دخول لبريد غير مضاف في الفريق: رسالة «هذا البريد غير مضاف في النظام».

## خطوات أمان إضافية (لا تحتاج SQL)
- **الحسابات السبعة بلا مستخدم في `auth.users`:** لا تصل لأي بيانات بعد التشغيل. يمكن حذفها من Authentication ← Users.
- **إيقاف التسجيل المفتوح:** Authentication ← Providers/Sign In ← إيقاف «Allow new users to sign up» يمنع إنشاء حسابات جديدة بالاتصال المباشر (فحص البريد قبل إرسال الرمز في الواجهة فقط).
  ملاحظة: بعدها الموظف الجديد يُدعى من لوحة Supabase (Invite user) بدل أن يُنشأ حسابه تلقائياً عند أول دخول.
- **جداول النسخ الاحتياطية (`projects_backup_0927`، `tasks_backup_0927`):** بعد التأكد أنها لم تعد لازمة:
  `drop table public.projects_backup_0927; drop table public.tasks_backup_0927;`
  أي نسخة احتياطية يدوية مستقبلاً: سمّها `<الجدول>_backup_<التاريخ>`، وأعد تشغيل `2026-11-29-security-hardening.sql` بعدها لتُغلق تلقائياً
  (Supabase يمنح المفتاح العام كل الصلاحيات على أي جدول جديد في public)، أو انسخها في schema غير مكشوف بدل public.
