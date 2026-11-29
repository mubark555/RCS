-- =====================================================================
--  التراجع عن 2026-11-29-security-hardening.sql
--  يعيد حذف الرسائل للمدير فقط، ويعيد صلاحيات projects_backup_0927 (يبقى مغلقاً بـ RLS بلا سياسات).
--  لا يعيد سياسة user_sessions_open_read المفتوحة (كانت ثغرة).
--  آمن للتكرار.
-- =====================================================================

begin;

drop policy if exists chat_messages_delete on public.chat_messages;
create policy chat_messages_delete on public.chat_messages for delete to authenticated using ((select public.my_role()) = 'manager');
drop policy if exists task_comments_delete on public.task_comments;
create policy task_comments_delete on public.task_comments for delete to authenticated using ((select public.my_role()) = 'manager');

do $$ begin
  if to_regclass('public.projects_backup_0927') is not null then
    execute 'grant all on public.projects_backup_0927 to authenticated';
  end if;
end $$;

commit;
