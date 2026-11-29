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

-- التصنيف اليدوي: إرجاع file_index_upsert الأصلي وحذف العمود (التصنيفات نفسها تبقى)
drop function if exists public.file_index_set_category(text[], text);
create or replace function public.file_index_upsert(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_old     public.file_index;
  v_new     public.file_index;
  v_src     text := coalesce(p ->> 'source', '');
  v_ref     text := coalesce(p ->> 'source_ref', '');
  v_svc     boolean := public.is_service_call();
  v_name    text := '';
  v_email   text := '';
  v_role    text := '';
  v_conf    text;
  v_try     int := 0;
  v_clean   jsonb := coalesce(p, '{}'::jsonb) - 'id' - 'archive_code' - 'created_at' - 'updated_at';
begin
  if v_src = '' or v_ref = '' then
    raise exception 'file_index_upsert: source و source_ref مطلوبان';
  end if;

  -- هوية المستخدم الحالي (لغير الخادم): لا نثق باسم الرافع القادم من المتصفح
  if not v_svc then
    select u.name, coalesce(u.email, ''), coalesce(u.role, 'member') into v_name, v_email, v_role
    from public.users u where u.id::text = public.my_user_id();
    if not found then  -- وضع التمهيد (لا يوجد بريد مربوط بعد)
      v_name := coalesce(auth.jwt() ->> 'email', ''); v_email := v_name; v_role := public.my_role();
    end if;
  end if;

  loop
    v_try := v_try + 1;
    select * into v_old from public.file_index where source = v_src and source_ref = v_ref for update;

    if found then
      v_new := jsonb_populate_record(v_old, v_clean);
      v_conf := case when v_new.source = 'finance' or trim(coalesce(v_new.category, '')) in ('مالية', 'فواتير')
                     then 'finance' else v_new.confidentiality end;
      -- يجب أن يملك صلاحية على الصف القديم والجديد معاً
      if not public.can_write_index(v_old.source, v_old.project, v_old.confidentiality)
         or not public.can_write_index(v_new.source, v_new.project, v_conf) then
        raise exception 'لا تملك صلاحية تعديل هذا الملف في الفهرس' using errcode = '42501';
      end if;
      if not v_svc and v_new.status = 'deleted' and v_old.status <> 'deleted' then
        v_new.deleted_by := v_name;
        v_new.deleted_at := now();
      end if;
      -- نطبّق قواعد الـ trigger مسبقاً لنعرف هل تغيّر شيء فعلاً (المزامنة لا تلمس الصفوف الثابتة)
      v_new.confidentiality := v_conf;
      if coalesce(v_old.uploaded_by_name, '') <> '' and v_old.uploaded_by_name <> 'غير معروف — قبل تفعيل الفهرسة' then
        v_new.uploaded_by_name := v_old.uploaded_by_name; v_new.uploaded_by_email := v_old.uploaded_by_email;
        v_new.uploaded_by_role := v_old.uploaded_by_role; v_new.uploaded_at := v_old.uploaded_at;
      end if;
      if v_new.status = 'active' then v_new.deleted_at := null; v_new.deleted_by := ''; end if;
      if coalesce(v_new.ext, '') = '' then v_new.ext := v_old.ext; end if;
      if v_new.status = 'deleted' and v_old.status = 'deleted' then
        v_new.deleted_at := v_old.deleted_at; v_new.deleted_by := v_old.deleted_by;
      end if;
      if (to_jsonb(v_new) - 'updated_at') = (to_jsonb(v_old) - 'updated_at') then
        return to_jsonb(v_old) || jsonb_build_object('_inserted', false, '_changed', false);
      end if;
      update public.file_index set
        name = v_new.name, ext = v_new.ext, mime = v_new.mime, size = v_new.size,
        storage = v_new.storage, storage_path = v_new.storage_path, drive_file_id = v_new.drive_file_id,
        drive_path = v_new.drive_path, url = v_new.url, project = v_new.project, category = v_new.category,
        task_id = v_new.task_id, task_title = v_new.task_title,
        uploaded_by_name = v_new.uploaded_by_name, uploaded_by_email = v_new.uploaded_by_email,
        uploaded_by_role = v_new.uploaded_by_role, uploaded_at = v_new.uploaded_at,
        confidentiality = v_new.confidentiality, status = v_new.status,
        deleted_at = v_new.deleted_at, deleted_by = v_new.deleted_by,
        checksum = v_new.checksum, note = v_new.note
      where id = v_old.id
      returning * into v_new;
      return to_jsonb(v_new) || jsonb_build_object('_inserted', false, '_changed', true);
    end if;

    -- جديد
    v_new := jsonb_populate_record(null::public.file_index, v_clean);
    v_conf := case when v_src = 'finance' or trim(coalesce(v_new.category, '')) in ('مالية', 'فواتير')
                   then 'finance' else coalesce(v_new.confidentiality, 'internal') end;
    if not public.can_write_index(v_src, v_new.project, v_conf) then
      raise exception 'لا تملك صلاحية تسجيل هذا الملف في الفهرس' using errcode = '42501';
    end if;
    if not v_svc and coalesce(v_new.status, 'active') = 'deleted' then
      -- أول تسجيل لملف قديم لحظة حذفه: الرافع من بيانات المصدر (أو «غير معروف»)، والحاذف من الجلسة
      if coalesce(v_new.uploaded_by_name, '') = '' then
        v_new.uploaded_by_name := 'غير معروف — قبل تفعيل الفهرسة';
        v_new.uploaded_by_email := ''; v_new.uploaded_by_role := '';
      end if;
      v_new.deleted_by := v_name;
      v_new.deleted_at := now();
    elsif not v_svc then
      v_new.uploaded_by_name  := v_name;
      v_new.uploaded_by_email := v_email;
      v_new.uploaded_by_role  := v_role;
      v_new.uploaded_at       := now();
    end if;
    begin
      insert into public.file_index (
        name, ext, mime, size, source, source_ref, storage, storage_path, drive_file_id, drive_path, url,
        project, category, task_id, task_title, uploaded_by_name, uploaded_by_email, uploaded_by_role,
        uploaded_at, confidentiality, status, deleted_at, deleted_by, checksum, note)
      values (
        coalesce(v_new.name, ''), coalesce(v_new.ext, ''), coalesce(v_new.mime, ''), coalesce(v_new.size, 0),
        v_src, v_ref, coalesce(v_new.storage, 'supabase'), coalesce(v_new.storage_path, ''),
        coalesce(v_new.drive_file_id, ''), coalesce(v_new.drive_path, ''), coalesce(v_new.url, ''),
        coalesce(v_new.project, ''), coalesce(v_new.category, ''), coalesce(v_new.task_id, ''),
        coalesce(v_new.task_title, ''), coalesce(v_new.uploaded_by_name, ''), coalesce(v_new.uploaded_by_email, ''),
        coalesce(v_new.uploaded_by_role, ''), coalesce(v_new.uploaded_at, now()), v_conf,
        coalesce(v_new.status, 'active'), v_new.deleted_at, coalesce(v_new.deleted_by, ''),
        coalesce(v_new.checksum, ''), coalesce(v_new.note, ''))
      returning * into v_new;
      return to_jsonb(v_new) || jsonb_build_object('_inserted', true, '_changed', true);
    exception when unique_violation then
      -- إدخال متزامن لنفس (source, source_ref): نعيد المحاولة كتحديث (التراجع يُرجع العدّاد أيضاً)
      if v_try >= 3 then raise; end if;
    end;
  end loop;
end $$;
alter table public.file_index drop column if exists category_manual;
-- الاسم الواضح: ⚠️ حذف العمود يضيّع الأسماء — خذ نسخة أولاً إن احتجتها: select archive_code, title from public.file_index where title <> '';
drop function if exists public.file_index_set_title(text, text);
drop index if exists public.file_index_untitled_idx;
alter table public.file_index drop column if exists title;
alter table public.file_index drop column if exists captured_at;

commit;
