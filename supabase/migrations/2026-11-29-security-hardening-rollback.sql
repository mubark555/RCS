-- =====================================================================
--  التراجع عن 2026-11-29-security-hardening.sql
--  يعيد حذف الرسائل للمدير فقط، ويعيد صلاحيات المستخدمين المسجّلين على جداول *_backup_*
--  (تبقى مغلقة بـ RLS بلا سياسات، ولا تُعاد صلاحيات المفتاح العام).
--  لا يعيد سياسة user_sessions_open_read المفتوحة (كانت ثغرة).
--  آمن للتكرار.
-- =====================================================================

begin;

drop policy if exists chat_messages_delete on public.chat_messages;
create policy chat_messages_delete on public.chat_messages for delete to authenticated using ((select public.my_role()) = 'manager');
drop policy if exists task_comments_delete on public.task_comments;
create policy task_comments_delete on public.task_comments for delete to authenticated using ((select public.my_role()) = 'manager');

do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname like '%\_backup\_%' loop
    execute format('grant all on public.%I to authenticated', t);
  end loop;
end $$;

commit;
