-- =====================================================================
--  التراجع عن 2026-11-29-file-index-autofill.sql
--  يحذف الـ triggers ودوال التعبئة، ويعيد الدوال كما في 2026-11-28-file-index.sql.
--  صفوف الفهرس وأرقام الأرشفة تبقى كما هي (لا يُحذف شيء). صفوف المصدرين meeting و task_link
--  تُعلَّم «محذوف» قبل إعادة القيد القديم على المصادر.
--  آمن للتكرار.
-- =====================================================================

begin;

drop trigger if exists file_index_files_trg on public.files;
drop trigger if exists file_index_task_comments_trg on public.task_comments;
drop trigger if exists file_index_meetings_trg on public.meetings;
drop trigger if exists file_index_tasks_trg on public.tasks;
do $$ begin
  if to_regclass('public.chat_messages') is not null then
    execute 'drop trigger if exists file_index_chat_trg on public.chat_messages';
  end if;
end $$;

drop function if exists public.file_index_backfill();
drop function if exists public.file_index_on_change();
drop function if exists public.file_index_sync_row(text, text, boolean, boolean);
drop function if exists public.file_index_sync_row(text, text, boolean);
drop function if exists public.file_index_entries_links(text, text, jsonb, text, timestamptz, text, text, text, text);
drop function if exists public.file_index_entries_message(text, text, jsonb, text, timestamptz, text, text, text, text);
drop function if exists public.file_index_entry_file(public.files, boolean);
drop function if exists public.file_index_entry_file(public.files);
drop function if exists public.file_index_guess_uploader(text, timestamptz);
drop function if exists public.file_index_me();
drop function if exists public.file_index_mark_ref(text, text, text);
drop function if exists public.file_index_mark_gone(text, text, text[], text);
drop function if exists public.file_index_put(jsonb, boolean);

-- المصدران الجديدان: الصفوف تبقى لكن تُنقل للمصدر link حتى يقبلها القيد القديم
-- (الـ guard يمنع تغيير المصدر عادةً — نوقفه لهذا التحديث فقط)
alter table public.file_index disable trigger file_index_guard_trg;
update public.file_index set source = 'link', source_ref = source || ':' || source_ref where source in ('meeting', 'task_link');
alter table public.file_index enable trigger file_index_guard_trg;
alter table public.file_index drop constraint if exists file_index_source_chk;
alter table public.file_index add constraint file_index_source_chk
  check (source in ('archive','task_attachment','finance','project_file','task_comment','chat','drive','link'));

-- الدوال كما في 2026-11-28-file-index.sql
create or replace function public.archive_category_code(p_category text, p_source text)
returns text language sql immutable as $$
  select coalesce(
    case trim(coalesce(p_category, ''))
      when 'عقود'       then 'CON'
      when 'تصاميم'     then 'DSN'
      when 'عروض'       then 'PRS'
      when 'تقارير'     then 'RPT'
      when 'فواتير'     then 'INV'
      when 'محاضر'      then 'MIN'
      when 'تسجيلات'    then 'REC'
      when 'أخرى'       then 'OTH'
      when 'مرفق مهمة'  then 'TSK'
      when 'ملف مشروع'  then 'PRJ'
      when 'مالية'      then 'FIN'
      when 'محادثة'     then 'CHT'
    end,
    case coalesce(p_source, '')
      when 'task_attachment' then 'TSK'
      when 'task_comment'    then 'CHT'
      when 'chat'            then 'CHT'
      when 'finance'         then 'FIN'
      when 'project_file'    then 'PRJ'
      else 'OTH'
    end);
$$;

create or replace function public.is_service_call()
returns boolean language sql stable as $$
  select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or (auth.jwt() is null and session_user not in ('authenticator', 'anon', 'authenticated'));
$$;

create or replace function public.can_write_index(p_source text, p_project text, p_conf text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_service_call() or (
    public.is_member()
    and (coalesce(p_conf, '') <> 'finance' or public.perm_level('finance') >= 2)
    and (not public.client_limited() or coalesce(p_project, '') = any(public.my_projects()))
    and case p_source
      when 'archive'         then public.perm_level('archive') >= 2
      when 'project_file'    then public.perm_level('archive') >= 2
      when 'link'            then public.perm_level('archive') >= 2
      when 'task_attachment' then public.perm_level('archive') >= 2
      when 'finance'         then public.perm_level('finance') >= 2
      when 'task_comment'    then true                               -- من يشارك في شات المهمة
      when 'chat'            then public.perm_level('chat') >= 2
      else false                                                     -- drive: من الخادم فقط
    end
  );
$$;

create or replace function public.file_index_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- السرية: الفواتير/المالية = finance دائماً (لا يمكن خفضها)
  if new.source = 'finance' or trim(coalesce(new.category, '')) in ('مالية', 'فواتير') then
    new.confidentiality := 'finance';
  end if;
  if coalesce(new.ext, '') = '' and position('.' in coalesce(new.name, '')) > 0 then
    new.ext := lower(left(regexp_replace(new.name, '^.*\.', ''), 10));
  end if;
  if new.status = 'deleted' and new.deleted_at is null then new.deleted_at := now(); end if;
  if new.status = 'active' then new.deleted_at := null; new.deleted_by := ''; end if;

  if tg_op = 'INSERT' then
    -- الرقم يُولَّد هنا دائماً، ويُتجاهَل أي رقم مُرسل من الخارج
    new.archive_code := public.next_archive_code(new.project, new.category, new.source, new.uploaded_at);
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE: الرقم والمصدر وتاريخ الإنشاء ثابتة
  new.archive_code := old.archive_code;
  new.source       := old.source;
  new.source_ref   := old.source_ref;
  new.created_at   := old.created_at;
  new.updated_at   := now();
  -- الرافع ثابت بعد معرفته (المزامنة لا تمسحه ولا تستبدله)
  if coalesce(old.uploaded_by_name, '') <> '' and old.uploaded_by_name <> 'غير معروف — قبل تفعيل الفهرسة' then
    new.uploaded_by_name  := old.uploaded_by_name;
    new.uploaded_by_email := old.uploaded_by_email;
    new.uploaded_by_role  := old.uploaded_by_role;
    new.uploaded_at       := old.uploaded_at;
  end if;
  return new;
end $$;

commit;
