-- =====================================================================
--  تقوية الحماية — تصحيحات لقواعد شُغّلت فيها نسخ أقدم من ملفات الترحيل
--
--  1) user_sessions_open_read: سياسة قراءة مفتوحة للجميع (USING true) كانت تُنشئها النسخة
--     القديمة من 2026-11-daily-attendance.sql إن شُغّل قبل ملفات الحماية، ولا يحذفها أي ملف لاحق
--     → أي حساب مسجّل (حتى غير المضاف في الفريق) يقرأ جلسات الدخول (البريد والأجهزة). تُحذف هنا.
--  2) حذف الرسائل: صاحب الرسالة يحذف رسالته في المحادثات وشات المهام (كما تسمح الواجهة)،
--     بدل المدير فقط — كان الحذف يُرفض بصمت بينما يُحذف المرفق من التخزين فتبقى الرسالة بمرفق مكسور.
--  3) جداول النسخ الاحتياطية اليدوية (أي جدول في public اسمه يحتوي «_backup_»، مثل projects_backup_0927
--     و tasks_backup_0927): تُفعَّل عليها RLS وتُسحب صلاحياتها من المفتاح العام والمستخدمين.
--     البيانات تبقى كما هي لمالك قاعدة البيانات (SQL Editor). احذفها يدوياً بعد التأكد أنها لم تعد لازمة.
--
--  شغّله بعد: 2026-11-security.sql و 2026-11-role-permissions.sql (وأي وقت بعدهما — آمن للتكرار).
--  للتراجع: 2026-11-29-security-hardening-rollback.sql
-- =====================================================================

begin;

do $$ begin
  if to_regprocedure('public.my_role()') is null or to_regprocedure('public.my_names()') is null then
    raise exception 'شغّل 2026-11-security.sql و 2026-11-role-permissions.sql أولاً.';
  end if;
end $$;

-- 1) لا قراءة مفتوحة لجلسات الدخول
do $$ begin
  if to_regclass('public.user_sessions') is not null then
    execute 'drop policy if exists user_sessions_open_read on public.user_sessions';
    execute 'revoke all on public.user_sessions from anon';
  end if;
end $$;

-- 2) صاحب الرسالة يحذف رسالته
drop policy if exists chat_messages_delete on public.chat_messages;
create policy chat_messages_delete on public.chat_messages for delete to authenticated using (
  (select public.my_role()) = 'manager' or author = any((select public.my_names())::text[]));
drop policy if exists task_comments_delete on public.task_comments;
create policy task_comments_delete on public.task_comments for delete to authenticated using (
  (select public.my_role()) = 'manager' or author = any((select public.my_names())::text[]));

-- 3) جداول النسخ الاحتياطية اليدوية (*_backup_*)
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname like '%\_backup\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    raise notice 'أُغلق جدول النسخة الاحتياطية: %', t;
  end loop;
end $$;

commit;
