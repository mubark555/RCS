-- =====================================================================
--  التراجع عن فهرس الأرشيف (2026-11-28-file-index.sql)
--  ⚠️ يحذف جدول الفهرس (file_index) وعدّاد أرقام الأرشفة نهائياً — أرقام الأرشفة المولّدة تضيع.
--     خذ نسخة أولاً إن احتجتها:  select * from public.file_index;
--  لا يمس جدول الملفات (files) ولا ملفات التخزين، ويبقي عمودي uploaded_by / uploaded_by_email (غير ضارة).
--  آمن للتكرار.
-- =====================================================================

-- كل الملف في معاملة واحدة: إما يُطبَّق كاملاً أو لا يتغيّر شيء
begin;

drop table if exists public.file_index cascade;       -- يحذف السياسة والـ trigger معه
drop table if exists public.archive_counters cascade;
drop table if exists public.archive_sync_seen cascade;

drop function if exists public.file_index_mark_missing(text, text[], text);
drop function if exists public.file_index_upsert_many(jsonb, text);
drop function if exists public.file_index_upsert_many(jsonb);
drop function if exists public.file_index_upsert(jsonb);
drop function if exists public.can_write_index(text, text, text);
drop function if exists public.can_read_index(text, text);
drop function if exists public.is_service_call();
drop function if exists public.file_index_guard();
drop function if exists public.next_archive_code(text, text, text, timestamptz);
drop function if exists public.archive_category_code(text, text);
drop function if exists public.archive_project_code(text);
drop function if exists public.archive_norm(text);

-- إرجاع can_write_setting كما في 2026-11-role-permissions.sql (بدون archive_codes)
create or replace function public.can_write_setting(p_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member() and case
    when p_key in ('permissions', 'finance_access') then public.has_ability('permissions')
    when p_key in ('branding', 'notify', 'drive_oauth') then public.perm_level('settings') >= 2
    else true
  end;
$$;

commit;
