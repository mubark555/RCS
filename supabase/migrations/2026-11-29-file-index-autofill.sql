-- =====================================================================
--  فهرس الأرشيف — التعبئة التلقائية من داخل قاعدة البيانات (بلا مفتاح الخدمة)
--
--  1) Triggers على: files، task_comments (مرفقات)، chat_messages (مرفقات)، meetings (روابط التسجيلات
--     والمستندات)، tasks (روابط المهام): أي ملف جديد أو معدّل أو محذوف من أي مكان في النظام يدخل الفهرس فوراً
--     — البيانات من الجدول نفسه، لا من المتصفح، ولا يحتاج SUPABASE_SERVICE_ROLE_KEY.
--     فشل الفهرسة لا يُفشل حفظ الملف أبداً (مُحاط بمعالجة أخطاء).
--  2) file_index_backfill(): تعبئة كل الملفات الموجودة دفعة واحدة. يشغّلها المدير من
--     «تخصيص النظام ← فهرس الأرشيف ← مزامنة الفهرس» بجلسته (يتطلب تعديل «تخصيص النظام»)، أو من SQL Editor.
--     آمنة للتكرار، وتعلّم «محذوف» على ما اختفى من مصدره.
--  3) مصدران جديدان: meeting (روابط الاجتماعات/المحاضر) و task_link (روابط المهام).
--  4) ملفات Google Drive: يسمح لمن يملك تعديل «Google Drive» بتسجيلها (حتى بدون مفتاح الخدمة)،
--     بشرط أن يكون الرابط على drive.google.com / docs.google.com وأن يطابق المعرّف source_ref.
--  5) files.kind = 'drive': ملف رُفع إلى Drive من صفحة الفهرس ويظهر في صفحة المشروع
--     (path = 'drive:<معرّف الملف>') — يُفهرس كصف Drive واحد (لا تكرار مع مزامنة Drive).
--
--  شغّله بعد 2026-11-28-file-index.sql. آمن للتكرار. للتراجع: 2026-11-29-file-index-autofill-rollback.sql
-- =====================================================================

begin;

do $$ begin
  if to_regclass('public.file_index') is null then
    raise exception 'شغّل 2026-11-28-file-index.sql أولاً.';
  end if;
end $$;

-- ---------- مصادر جديدة ----------
alter table public.file_index drop constraint if exists file_index_source_chk;
alter table public.file_index add constraint file_index_source_chk
  check (source in ('archive','task_attachment','finance','project_file','task_comment','chat','drive','link','meeting','task_link'));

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
      when 'مستندات'    then 'DOC'
    end,
    case coalesce(p_source, '')
      when 'task_attachment' then 'TSK'
      when 'task_link'       then 'TSK'
      when 'task_comment'    then 'CHT'
      when 'chat'            then 'CHT'
      when 'finance'         then 'FIN'
      when 'project_file'    then 'PRJ'
      when 'meeting'         then 'MIN'
      else 'OTH'
    end);
$$;

-- ---------- الكتابة الموثوقة من داخل قاعدة البيانات ----------
-- علامة على مستوى المعاملة تضعها دوال الـ trigger فقط (security definer). لا يمكن ضبطها من API:
-- PostgREST لا يتيح إلا دوال public، ولا يضبط من الطلب إلا متغيرات request.*
create or replace function public.is_service_call()
returns boolean language sql stable as $$
  select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or coalesce(current_setting('gcc.trusted_index', true), '') = '1'
      or (auth.jwt() is null and session_user not in ('authenticator', 'anon', 'authenticated'));
$$;

-- Drive: من يملك تعديل «Google Drive» يسجّل ملفاته (رفع النظام لا يحتاج مفتاح الخدمة بعد الآن)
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
      when 'task_comment'    then true
      when 'chat'            then public.perm_level('chat') >= 2
      when 'drive'           then false  -- ملفات Drive: من الخادم (مفتاح الخدمة) أو من داخل قاعدة البيانات فقط
      when 'meeting'         then public.perm_level('meetings') >= 2
      when 'task_link'       then public.perm_level('tasks') >= 2
      else false
    end
  );
$$;

-- ثوابت الصف + قيد روابط Drive لغير الكتابة الموثوقة
create or replace function public.file_index_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.source = 'drive' and not public.is_service_call() then
    if coalesce(new.drive_file_id, '') <> new.source_ref
       or (coalesce(new.url, '') <> '' and new.url !~ '^https://(drive|docs)\.google\.com/') then
      raise exception 'ملف Drive غير صالح: يجب أن يطابق المعرّف ويكون الرابط على drive.google.com' using errcode = '42501';
    end if;
  end if;
  if new.source = 'finance' or trim(coalesce(new.category, '')) in ('مالية', 'فواتير') then
    new.confidentiality := 'finance';
  end if;
  if coalesce(new.ext, '') = '' and position('.' in coalesce(new.name, '')) > 0 then
    new.ext := lower(left(regexp_replace(new.name, '^.*\.', ''), 10));
  end if;
  if new.status = 'deleted' and new.deleted_at is null then new.deleted_at := now(); end if;
  if new.status = 'active' then new.deleted_at := null; new.deleted_by := ''; end if;

  if tg_op = 'INSERT' then
    new.archive_code := public.next_archive_code(new.project, new.category, new.source, new.uploaded_at);
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  new.archive_code := old.archive_code;
  new.source       := old.source;
  new.source_ref   := old.source_ref;
  new.created_at   := old.created_at;
  new.updated_at   := now();
  if coalesce(old.uploaded_by_name, '') <> '' and old.uploaded_by_name <> 'غير معروف — قبل تفعيل الفهرسة' then
    new.uploaded_by_name  := old.uploaded_by_name;
    new.uploaded_by_email := old.uploaded_by_email;
    new.uploaded_by_role  := old.uploaded_by_role;
    new.uploaded_at       := old.uploaded_at;
  end if;
  return new;
end $$;

-- كتابة موثوقة (من داخل قاعدة البيانات فقط): upsert بنفس قواعد file_index_upsert
create or replace function public.file_index_put(p jsonb, p_log boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_res jsonb;
  v_actor text;
begin
  perform set_config('gcc.trusted_index', '1', true);
  begin
    v_res := public.file_index_upsert(p);
  exception when others then
    perform set_config('gcc.trusted_index', '', true);
    raise;
  end;
  perform set_config('gcc.trusted_index', '', true);
  if p_log and (v_res ->> '_inserted')::boolean then
    select u.name into v_actor from public.users u where u.id::text = public.my_user_id();
    insert into public.activity (actor, action, entity, label, entity_id, project)
    values (coalesce(v_actor, v_res ->> 'uploaded_by_name', ''), 'create', 'ملف',
            concat_ws(' — ', v_res ->> 'archive_code', v_res ->> 'name'), v_res ->> 'id', coalesce(v_res ->> 'project', ''));
  end if;
  return v_res;
end $$;

-- «محذوف» لكل صفوف مصدر ما زالت فعّالة (اختياري: باستثناء مراجع ما زالت موجودة)
create or replace function public.file_index_mark_gone(p_source text, p_prefix text, p_keep text[] default '{}', p_by text default '')
returns int language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  n int := 0;
  v_by text := p_by;
begin
  if coalesce(v_by, '') = '' then
    select u.name into v_by from public.users u where u.id::text = public.my_user_id();
  end if;
  for r in select * from public.file_index
           where source = p_source and status = 'active'
             and (p_prefix is null or source_ref like p_prefix || '%')
             and not (source_ref = any(coalesce(p_keep, '{}'))) loop
    perform public.file_index_put(jsonb_build_object('source', r.source, 'source_ref', r.source_ref, 'status', 'deleted',
      'deleted_by', coalesce(v_by, ''), 'deleted_at', now()), false);
    insert into public.activity (actor, action, entity, label, entity_id, project)
    values (coalesce(v_by, ''), 'delete', 'ملف', concat_ws(' — ', r.archive_code, r.name), r.id::text, coalesce(r.project, ''));
    n := n + 1;
  end loop;
  return n;
end $$;

-- «محذوف» لمرجع واحد بالضبط (حذف ملف من جدول files)
create or replace function public.file_index_mark_ref(p_source text, p_ref text, p_by text default '')
returns int language plpgsql volatile security definer set search_path = public as $$
declare
  r public.file_index;
  v_by text := p_by;
begin
  select * into r from public.file_index where source = p_source and source_ref = p_ref and status = 'active';
  if not found then return 0; end if;
  if coalesce(v_by, '') = '' then
    select u.name into v_by from public.users u where u.id::text = public.my_user_id();
  end if;
  perform public.file_index_put(jsonb_build_object('source', p_source, 'source_ref', p_ref, 'status', 'deleted',
    'deleted_by', coalesce(v_by, ''), 'deleted_at', now()), false);
  insert into public.activity (actor, action, entity, label, entity_id, project)
  values (coalesce(v_by, ''), 'delete', 'ملف', concat_ws(' — ', r.archive_code, r.name), r.id::text, coalesce(r.project, ''));
  return 1;
end $$;

-- =====================================================================
--  بناء صفوف الفهرس من جداول المصدر (نفس قواعد lib/fileIndexEntries.mjs)
-- =====================================================================
drop function if exists public.file_index_entry_file(public.files);
drop function if exists public.file_index_sync_row(text, text, boolean);
create or replace function public.file_index_me()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select u.name from public.users u where u.id::text = public.my_user_id()), '');
$$;

-- الرافع لملف قديم: نشاط فيه اسم الملف خلال دقيقتين من وقت الرفع، وإلا «غير معروف»
create or replace function public.file_index_guess_uploader(p_name text, p_at timestamptz)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select a.actor from public.activity a
    where a.actor <> '' and a.label like '%' || p_name || '%'
      and a.created_at between p_at - interval '2 minutes' and p_at + interval '2 minutes'
    order by abs(extract(epoch from a.created_at - p_at)) limit 1
  ), 'غير معروف — قبل تفعيل الفهرسة');
$$;

-- p_new: رفع جديد الآن (الرافع = المستخدم الحالي إن لم يُحدَّد). في التعبئة والتعديل: من السجل أو «غير معروف»
create or replace function public.file_index_entry_file(f public.files, p_new boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_src text;
  v_drive text := case when coalesce(f.kind, '') = 'drive' then regexp_replace(coalesce(f.path, ''), '^drive:', '') else '' end;
  v_task text := '';
  v_root text := '';
begin
  v_src := case
    when coalesce(f.kind, '') = 'drive' and v_drive <> '' then 'drive'
    when coalesce(f.ref, '') ~ '^(invoice|payment):' or coalesce(f.category, '') in ('مالية', 'فواتير') then 'finance'
    when coalesce(f.kind, '') = 'link' then 'link'
    when coalesce(f.task_id, '') <> '' or coalesce(f.category, '') = 'مرفق مهمة' then 'task_attachment'
    when coalesce(f.category, '') = 'ملف مشروع' then 'project_file'
    else 'archive' end;
  if coalesce(f.task_id, '') <> '' then
    select t.task into v_task from public.tasks t where t.id::text = f.task_id;
  end if;
  if v_src = 'drive' then
    select coalesce(s.value ->> 'root_name', '') into v_root from public.app_settings s where s.key = 'drive_oauth';
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'source', v_src,
    'source_ref', case when v_src = 'drive' then v_drive else f.id::text end,
    'name', coalesce(f.name, ''),
    'mime', coalesce(f.mime, ''),
    'size', coalesce(f.size, 0),
    'storage', case v_src when 'drive' then 'drive' when 'link' then 'external' else case when coalesce(f.kind, '') = 'link' then 'external' else 'supabase' end end,
    'storage_path', case when coalesce(f.kind, '') in ('link', 'drive') then '' else coalesce(f.path, '') end,
    'drive_file_id', case when v_src = 'drive' then v_drive else '' end,
    'drive_path', case when v_src = 'drive' then concat_ws(' / ', nullif(v_root, ''), nullif(f.project, ''), nullif(f.category, ''), f.name) else null end,
    'url', case when coalesce(f.kind, '') in ('link', 'drive') then coalesce(f.url, '') else '' end,
    'project', coalesce(f.project, ''),
    'category', coalesce(f.category, ''),
    'task_id', coalesce(f.task_id, ''),
    'task_title', coalesce(v_task, ''),
    'note', concat_ws(' · ', nullif(f.note, ''), nullif(f.ref, '')),
    'uploaded_at', f.created_at,
    'uploaded_by_name', coalesce(nullif(f.uploaded_by, ''), case when p_new then nullif(public.file_index_me(), '') end,
                                 public.file_index_guess_uploader(f.name, f.created_at)),
    'uploaded_by_email', coalesce(f.uploaded_by_email, '')
  ));
end $$;

-- مرفقات رسالة (شات المهمة أو المحادثات): صف لكل مرفق برقم ثابت <id>#<ترتيب المرفق>
create or replace function public.file_index_entries_message(p_source text, p_id text, p_atts jsonb, p_author text,
  p_at timestamptz, p_project text, p_task_id text, p_task_title text, p_note text)
returns setof jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'source', p_source, 'source_ref', p_id || '#' || (a.i - 1),
    'name', coalesce(a.v ->> 'name', ''), 'mime', coalesce(a.v ->> 'mime', ''),
    'size', coalesce(nullif(a.v ->> 'size', '')::bigint, 0),
    'storage', 'supabase', 'storage_path', coalesce(a.v ->> 'path', ''),
    'project', coalesce(p_project, ''), 'category', 'محادثة',
    'task_id', coalesce(p_task_id, ''), 'task_title', coalesce(p_task_title, ''), 'note', coalesce(p_note, ''),
    'uploaded_at', p_at, 'uploaded_by_name', coalesce(nullif(p_author, ''), 'غير معروف — قبل تفعيل الفهرسة'))
  from jsonb_array_elements(case when jsonb_typeof(p_atts) = 'array' then p_atts else '[]'::jsonb end) with ordinality a(v, i)
  where coalesce(a.v ->> 'path', a.v ->> 'name', '') <> '';
$$;

-- روابط (اجتماع أو مهمة): المرجع <id>#<md5 الرابط> — ثابت مع الحذف وإعادة الترتيب
create or replace function public.file_index_entries_links(p_source text, p_id text, p_links jsonb, p_author text,
  p_at timestamptz, p_project text, p_task_id text, p_task_title text, p_note text)
returns setof jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'source', p_source, 'source_ref', p_id || '#' || md5(l.v ->> 'url'),
    'name', coalesce(nullif(l.v ->> 'label', ''), nullif(l.v ->> 'type', ''), l.v ->> 'url'),
    'storage', 'external', 'url', l.v ->> 'url',
    'project', coalesce(p_project, ''),
    'category', case when p_source = 'task_link' then 'مرفق مهمة'
                     when coalesce(l.v ->> 'type', '') ~ 'تسجيل' then 'تسجيلات' else 'محاضر' end,
    'task_id', coalesce(p_task_id, ''), 'task_title', coalesce(p_task_title, ''), 'note', coalesce(p_note, ''),
    'uploaded_at', p_at, 'uploaded_by_name', coalesce(nullif(p_author, ''), 'غير معروف — قبل تفعيل الفهرسة'))
  from jsonb_array_elements(case when jsonb_typeof(p_links) = 'array' then p_links else '[]'::jsonb end) l(v)
  where coalesce(l.v ->> 'url', '') ~ '^https?://';
$$;

-- فهرسة صف واحد من كل مصدر (تُستخدم في الـ triggers وفي التعبئة الشاملة)
create or replace function public.file_index_sync_row(p_table text, p_id text, p_log boolean default true, p_new boolean default false)
returns int language plpgsql volatile security definer set search_path = public as $$
declare
  n int := 0;
  e jsonb;
  keep text[] := '{}';
  f public.files;
  c record;
  m record;
  t record;
  v_proj text;
  v_title text;
begin
  if p_table = 'files' then
    select * into f from public.files where id::text = p_id;
    if not found then return 0; end if;
    perform public.file_index_put(public.file_index_entry_file(f, p_new), p_log);
    return 1;
  elsif p_table = 'task_comments' then
    select tc.*, tk.project as t_project, tk.task as t_title into c
    from public.task_comments tc left join public.tasks tk on tk.id = tc.task_id where tc.id::text = p_id;
    if not found then return 0; end if;
    for e in select * from public.file_index_entries_message('task_comment', c.id::text, c.attachments, c.author, c.created_at,
                                                             c.t_project, c.task_id::text, c.t_title, 'شات المهمة') loop
      perform public.file_index_put(e, p_log); keep := keep || (e ->> 'source_ref'); n := n + 1;
    end loop;
    perform public.file_index_mark_gone('task_comment', c.id::text || '#', keep);
  elsif p_table = 'chat_messages' then
    select * into c from public.chat_messages where id::text = p_id;
    if not found then return 0; end if;
    v_proj := '';
    if coalesce(c.channel, '') like 'project:%' then
      select p.name into v_proj from public.projects p where p.id::text = substr(c.channel, 9);
    end if;
    for e in select * from public.file_index_entries_message('chat', c.id::text, c.attachments, c.author, c.created_at, v_proj, '', '',
               case when c.channel = 'general' then 'المحادثة العامة' when coalesce(v_proj, '') <> '' then 'محادثة المشروع: ' || v_proj else c.channel end) loop
      perform public.file_index_put(e, p_log); keep := keep || (e ->> 'source_ref'); n := n + 1;
    end loop;
    perform public.file_index_mark_gone('chat', c.id::text || '#', keep);
  elsif p_table = 'meetings' then
    select * into m from public.meetings where id::text = p_id;
    if not found then return 0; end if;
    for e in select * from public.file_index_entries_links('meeting', m.id::text, m.links, m.created_by, m.created_at, m.project, '', '', m.title) loop
      perform public.file_index_put(e, p_log); keep := keep || (e ->> 'source_ref'); n := n + 1;
    end loop;
    perform public.file_index_mark_gone('meeting', m.id::text || '#', keep);
  elsif p_table = 'tasks' then
    select * into t from public.tasks where id::text = p_id;
    if not found then return 0; end if;
    for e in select * from public.file_index_entries_links('task_link', t.id::text, t.links, t.created_by, t.created_at, t.project, t.id::text, t.task, '') loop
      perform public.file_index_put(e, p_log); keep := keep || (e ->> 'source_ref'); n := n + 1;
    end loop;
    perform public.file_index_mark_gone('task_link', t.id::text || '#', keep);
  end if;
  return n;
end $$;

-- =====================================================================
--  Triggers: أي تغيير في المصدر ← الفهرس (فشل الفهرسة لا يُفشل الحفظ)
-- =====================================================================
create or replace function public.file_index_on_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_src text;
  v_ref text;
begin
  begin
    if tg_op = 'DELETE' then
      if tg_table_name = 'files' then
        if coalesce(old.kind, '') = 'drive' then
          v_src := 'drive'; v_ref := regexp_replace(coalesce(old.path, ''), '^drive:', '');
        else
          v_src := public.file_index_entry_file(old) ->> 'source'; v_ref := old.id::text;
        end if;
        perform public.file_index_mark_ref(v_src, v_ref, '');
      else
        perform public.file_index_mark_gone(
          case tg_table_name when 'task_comments' then 'task_comment' when 'chat_messages' then 'chat' when 'meetings' then 'meeting' else 'task_link' end,
          old.id::text || '#', '{}', '');
      end if;
      return old;
    end if;
    perform public.file_index_sync_row(tg_table_name, new.id::text, true, tg_op = 'INSERT');
  exception when others then
    raise warning 'file_index (%): %', tg_table_name, sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists file_index_files_trg on public.files;
create trigger file_index_files_trg after insert or update or delete on public.files
  for each row execute function public.file_index_on_change();

drop trigger if exists file_index_task_comments_trg on public.task_comments;
create trigger file_index_task_comments_trg after insert or update of attachments or delete on public.task_comments
  for each row execute function public.file_index_on_change();

do $$ begin
  if to_regclass('public.chat_messages') is not null then
    execute 'drop trigger if exists file_index_chat_trg on public.chat_messages';
    execute 'create trigger file_index_chat_trg after insert or update of attachments or delete on public.chat_messages
             for each row execute function public.file_index_on_change()';
  end if;
end $$;

drop trigger if exists file_index_meetings_trg on public.meetings;
create trigger file_index_meetings_trg after insert or update of links, project, title or delete on public.meetings
  for each row execute function public.file_index_on_change();

drop trigger if exists file_index_tasks_trg on public.tasks;
create trigger file_index_tasks_trg after insert or update of links, project, task or delete on public.tasks
  for each row execute function public.file_index_on_change();

-- =====================================================================
--  التعبئة الشاملة (للملفات الموجودة قبل الـ triggers)
--  يرجع: {indexed: {source: عدد}, inserted, deleted}
-- =====================================================================
create or replace function public.file_index_backfill()
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  v_before int;
  v_deleted int := 0;
  v_by text;
begin
  if not (public.is_service_call() or public.perm_level('settings') >= 2) then
    raise exception 'التعبئة الشاملة للفهرس لمن يملك تعديل «تخصيص النظام» فقط' using errcode = '42501';
  end if;
  v_by := coalesce(nullif(public.file_index_me(), ''), 'مزامنة الفهرس');
  select count(*) into v_before from public.file_index;

  for r in select id::text as id from public.files order by created_at loop
    perform public.file_index_sync_row('files', r.id, false);
  end loop;
  for r in select id::text as id from public.task_comments
           where jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) > 0 order by created_at loop
    perform public.file_index_sync_row('task_comments', r.id, false);
  end loop;
  if to_regclass('public.chat_messages') is not null then
    for r in execute 'select id::text as id from public.chat_messages
                      where jsonb_typeof(attachments) = ''array'' and jsonb_array_length(attachments) > 0 order by created_at' loop
      perform public.file_index_sync_row('chat_messages', r.id, false);
    end loop;
  end if;
  for r in select id::text as id from public.meetings where jsonb_typeof(links) = 'array' and jsonb_array_length(links) > 0 loop
    perform public.file_index_sync_row('meetings', r.id, false);
  end loop;
  for r in select id::text as id from public.tasks where jsonb_typeof(links) = 'array' and jsonb_array_length(links) > 0 loop
    perform public.file_index_sync_row('tasks', r.id, false);
  end loop;

  -- صفوف فهرس اختفى مصدرها (حُذف قبل تفعيل الـ triggers)
  for r in select fi.source, fi.source_ref from public.file_index fi
           where fi.status = 'active' and (
             (fi.source in ('archive','task_attachment','finance','project_file','link')
               and not exists (select 1 from public.files f where f.id::text = fi.source_ref))
             or (fi.source = 'task_comment' and not exists (select 1 from public.task_comments c where c.id::text = split_part(fi.source_ref, '#', 1)))
             or (fi.source = 'meeting' and not exists (select 1 from public.meetings m where m.id::text = split_part(fi.source_ref, '#', 1)))
             or (fi.source = 'task_link' and not exists (select 1 from public.tasks t where t.id::text = split_part(fi.source_ref, '#', 1)))
           ) loop
    v_deleted := v_deleted + public.file_index_mark_ref(r.source, r.source_ref, v_by);
  end loop;

  insert into public.activity (actor, action, entity, label)
  values (v_by, 'update', 'فهرس الأرشيف',
          format('تعبئة الفهرس: %s جديد، %s محذوف', (select count(*) from public.file_index) - v_before, v_deleted));

  return jsonb_build_object(
    'indexed', (select coalesce(jsonb_object_agg(source, n), '{}'::jsonb) from
                 (select source, count(*) as n from public.file_index where status = 'active' group by source) x),
    'inserted', (select count(*) from public.file_index) - v_before,
    'deleted', v_deleted,
    'total_active', (select count(*) from public.file_index where status = 'active'));
end $$;

-- ---------- التصنيف اليدوي (التعديل الجماعي من الفهرس) ----------
-- category_manual: صف عُدّل تصنيفه يدوياً — المزامنة والاستنتاج من مسار Drive / نوع الملف لا يغيّرانه.
-- رقم الأرشفة لا يتغير أبداً (الـ guard يثبّته)، حتى لو تغيّر التصنيف.
alter table public.file_index add column if not exists category_manual boolean not null default false;
-- الاسم الواضح (title): اسم مفهوم للملف (مثل «لقطات جولة العلا — اليوم الأول» بدل C3907.MP4).
-- لا يغيّر اسم الملف في Drive ولا في التخزين، ولا رقم الأرشفة.
alter table public.file_index add column if not exists title text not null default '';
-- تاريخ التصوير/الإنشاء الأصلي للملف (من Drive: بيانات الصورة، أو آخر تعديل محفوظ من الجهاز قبل الرفع) — للاسم التلقائي
alter table public.file_index add column if not exists captured_at timestamptz;
create index if not exists file_index_untitled_idx on public.file_index ((title = '')) where status = 'active';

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
      -- تصنيف عُدّل يدوياً من الفهرس لا تغيّره المزامنة ولا الاستنتاج التلقائي
      if v_old.category_manual then v_new.category := v_old.category; end if;
      -- الاسم الواضح يُعدَّل فقط من file_index_set_title — المزامنة وأي upsert لا تمسحه ولا تغيّره
      v_new.title := v_old.title;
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
        uploaded_by_role = v_new.uploaded_by_role, uploaded_at = v_new.uploaded_at, captured_at = v_new.captured_at,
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
        uploaded_at, confidentiality, status, deleted_at, deleted_by, checksum, note, captured_at)
      values (
        coalesce(v_new.name, ''), coalesce(v_new.ext, ''), coalesce(v_new.mime, ''), coalesce(v_new.size, 0),
        v_src, v_ref, coalesce(v_new.storage, 'supabase'), coalesce(v_new.storage_path, ''),
        coalesce(v_new.drive_file_id, ''), coalesce(v_new.drive_path, ''), coalesce(v_new.url, ''),
        coalesce(v_new.project, ''), coalesce(v_new.category, ''), coalesce(v_new.task_id, ''),
        coalesce(v_new.task_title, ''), coalesce(v_new.uploaded_by_name, ''), coalesce(v_new.uploaded_by_email, ''),
        coalesce(v_new.uploaded_by_role, ''), coalesce(v_new.uploaded_at, now()), v_conf,
        coalesce(v_new.status, 'active'), v_new.deleted_at, coalesce(v_new.deleted_by, ''),
        coalesce(v_new.checksum, ''), coalesce(v_new.note, ''), v_new.captured_at)
      returning * into v_new;
      return to_jsonb(v_new) || jsonb_build_object('_inserted', true, '_changed', true);
    exception when unique_violation then
      -- إدخال متزامن لنفس (source, source_ref): نعيد المحاولة كتحديث (التراجع يُرجع العدّاد أيضاً)
      if v_try >= 3 then raise; end if;
    end;
  end loop;
end $$;

create or replace function public.file_index_set_category(p_ids text[], p_category text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  r       public.file_index;
  v_cat   text := trim(coalesce(p_category, ''));
  v_conf  text;
  v_n     int := 0;
  v_skip  int := 0;
  v_by    text;
begin
  if v_cat = '' then raise exception 'اختر التصنيف'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 5000 then raise exception 'الحد 5000 ملف في المرة'; end if;
  if not (public.is_service_call() or (public.is_member() and public.perm_level('archive') >= 2)) then
    raise exception 'تعديل التصنيف لمن يملك تعديل «فهرس الأرشيف»' using errcode = '42501';
  end if;
  v_by := coalesce(nullif(public.file_index_me(), ''), 'غير معروف');
  for r in select * from public.file_index where id::text = any(coalesce(p_ids, '{}')) order by archive_code for update loop
    v_conf := case when r.source = 'finance' or v_cat in ('مالية', 'فواتير') then 'finance' else r.confidentiality end;
    if not public.is_service_call() and (
         (v_conf = 'finance' and public.perm_level('finance') < 2)
         or (public.client_limited() and not (coalesce(r.project, '') = any(public.my_projects())))) then
      v_skip := v_skip + 1; continue;
    end if;
    if r.category = v_cat and r.category_manual then continue; end if;
    update public.file_index set category = v_cat, category_manual = true, confidentiality = v_conf where id = r.id;
    v_n := v_n + 1;
  end loop;
  if v_n > 0 then
    insert into public.activity (actor, action, entity, label)
    values (v_by, 'update', 'فهرس الأرشيف', format('تعديل تصنيف %s ملف إلى «%s»', v_n, v_cat));
  end if;
  return jsonb_build_object('updated', v_n, 'skipped', v_skip);
end $$;

-- الاسم الواضح: دالة security definer تعدّل عمود title فقط (لا تفتح أي تعديل آخر على الفهرس)،
-- وتسجّل من عدّل ومتى في سجل الأنشطة. فارغ = يرجع للاسم التلقائي المقترح.
create or replace function public.file_index_set_title(p_id text, p_title text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  r      public.file_index;
  v_t    text := left(regexp_replace(trim(coalesce(p_title, '')), '\s+', ' ', 'g'), 200);
  v_scope text;
begin
  select * into r from public.file_index where id::text = p_id for update;
  if not found then raise exception 'الملف غير موجود في الفهرس'; end if;
  -- أعضاء الفريق (لا العميل) في مشاريعهم — يكفي «اطلاع» على الأرشيف. تعدّل عمود الاسم الواضح فقط.
  if not public.is_service_call() then
    if not public.is_member() or public.my_role() = 'client' or public.perm_level('archive') < 1 then
      raise exception 'تسمية الملفات لأعضاء الفريق فقط' using errcode = '42501';
    end if;
    select coalesce(nullif(s.value -> public.my_user_id() ->> 'scope', ''), case when public.my_role() = 'manager' then 'all' else 'own' end)
      into v_scope from public.app_settings s where s.key = 'permissions';
    v_scope := coalesce(v_scope, case when public.my_role() = 'manager' then 'all' else 'own' end);
    if (v_scope <> 'all' and not (coalesce(r.project, '') <> '' and r.project = any(public.my_projects())))
       or (r.confidentiality = 'finance' and public.perm_level('finance') < 1) then
      raise exception 'تسمية ملفات مشاريعك فقط' using errcode = '42501';
    end if;
  end if;
  if r.title is distinct from v_t then
    update public.file_index set title = v_t where id = r.id returning * into r;
    insert into public.activity (actor, action, entity, label, entity_id, project)
    values (coalesce(nullif(public.file_index_me(), ''), 'غير معروف'), 'update', 'ملف',
            format('%s — %s', r.archive_code, case when v_t = '' then 'إرجاع الاسم التلقائي' else 'الاسم الواضح: ' || v_t end),
            r.id::text, coalesce(r.project, ''));
  end if;
  return jsonb_build_object('id', r.id, 'title', r.title, 'archive_code', r.archive_code);
end $$;

-- صلاحيات الدوال: الداخلية لا تُستدعى من API
do $$
declare f text;
begin
  foreach f in array array['file_index_put(jsonb,boolean)','file_index_mark_gone(text,text,text[],text)','file_index_mark_ref(text,text,text)','file_index_me()',
                           'file_index_guess_uploader(text,timestamptz)','file_index_entry_file(public.files,boolean)',
                           'file_index_entries_message(text,text,jsonb,text,timestamptz,text,text,text,text)',
                           'file_index_entries_links(text,text,jsonb,text,timestamptz,text,text,text,text)',
                           'file_index_sync_row(text,text,boolean,boolean)','file_index_on_change()','file_index_backfill()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.file_index_backfill() to authenticated;
revoke all on function public.file_index_set_category(text[], text) from public, anon;
grant execute on function public.file_index_set_category(text[], text) to authenticated;
revoke all on function public.file_index_set_title(text, text) from public, anon;
grant execute on function public.file_index_set_title(text, text) to authenticated;

commit;
