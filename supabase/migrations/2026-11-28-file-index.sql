-- =====================================================================
--  فهرس وأرشفة الملفات (file_index) — المرحلة 1: سجل الفهرسة
--
--  سجل موحّد لكل ملف يُرفع في GCC مهما كان مصدره (الأرشيف، مرفقات المهام، المالية،
--  ملفات المشاريع، شات المهام، المحادثات، Google Drive، الروابط) برقم أرشفة ثابت:
--      GCC-<رمز المشروع>-<رمز التصنيف>-<السنة>-<تسلسل 4 أرقام>   مثل GCC-HOM-DSN-2026-0042
--
--  • التسلسل سنوي وعام على كل المشاريع، يتولّد داخل Postgres (جدول عدّاد يُقفل صفّه
--    داخل نفس المعاملة) — لا فجوات عند التراجع، ولا يُولَّد في المتصفح أبداً.
--  • الرقم لا يتغير بعد توليده حتى لو تغيّر تصنيف الملف أو مشروعه.
--  • الكتابة فقط عبر الدالة file_index_upsert (لا سياسات insert/update/delete مباشرة):
--    تتحقق من الصلاحيات حسب المصدر، وتأخذ هوية الرافع من الجلسة لا من المتصفح.
--  • ملفات Google Drive (source = drive) تُكتب من الخادم فقط (service role) بعد التحقق منها عبر Drive API.
--  • لا يُحذف صف من الفهرس: الحذف = status 'deleted' + deleted_at + deleted_by.
--
--  شغّله بعد: 2026-11-security.sql ثم 2026-11-role-permissions.sql
--  آمن للتكرار، ولا يحذف أي بيانات. للتراجع: 2026-11-28-file-index-rollback.sql
-- =====================================================================

-- كل الملف في معاملة واحدة: إما يُطبَّق كاملاً أو لا يتغيّر شيء
begin;

do $$ begin
  if to_regprocedure('public.perm_level(text)') is null or to_regprocedure('public.client_limited()') is null then
    raise exception 'شغّل 2026-11-security.sql و 2026-11-role-permissions.sql أولاً (الدوال perm_level / client_limited غير موجودة).';
  end if;
end $$;

-- ---------- من رفع الملف (جدول الأرشيف الحالي) ----------
alter table public.files add column if not exists uploaded_by       text default '';
alter table public.files add column if not exists uploaded_by_email text default '';

-- ---------- جدول الفهرس ----------
create table if not exists public.file_index (
  id                uuid primary key default gen_random_uuid(),
  archive_code      text        not null unique,
  name              text        not null default '',
  ext               text        default '',
  mime              text        default '',
  size              bigint      default 0,
  source            text        not null,   -- archive | task_attachment | finance | project_file | task_comment | chat | drive | link
  source_ref        text        not null,   -- id صف files / <comment id>#<رقم المرفق> / Drive file id …
  storage           text        not null default 'supabase', -- supabase | drive | external
  storage_path      text        default '',
  drive_file_id     text        default '',
  drive_path        text        default '',
  url               text        default '',
  project           text        default '',
  category          text        default '',
  task_id           text        default '',
  task_title        text        default '',
  uploaded_by_name  text        default '',
  uploaded_by_email text        default '',
  uploaded_by_role  text        default '',
  uploaded_at       timestamptz not null default now(),
  confidentiality   text        not null default 'internal', -- public | internal | finance
  status            text        not null default 'active',   -- active | deleted
  deleted_at        timestamptz,
  deleted_by        text        default '',
  checksum          text        default '',   -- md5 من Drive إن وُجد
  note              text        default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint file_index_source_chk  check (source in ('archive','task_attachment','finance','project_file','task_comment','chat','drive','link')),
  constraint file_index_storage_chk check (storage in ('supabase','drive','external')),
  constraint file_index_conf_chk    check (confidentiality in ('public','internal','finance')),
  constraint file_index_status_chk  check (status in ('active','deleted')),
  constraint file_index_source_ref_uq unique (source, source_ref)
);

create index if not exists file_index_project_idx  on public.file_index (project);
create index if not exists file_index_uploaded_idx on public.file_index (uploaded_at desc);
create index if not exists file_index_status_idx   on public.file_index (status);
create index if not exists file_index_drive_idx    on public.file_index (drive_file_id) where drive_file_id <> '';
create index if not exists file_index_checksum_idx on public.file_index (checksum) where checksum <> '';

-- ---------- عدّاد التسلسل السنوي ----------
create table if not exists public.archive_counters (
  year int primary key,
  last int not null default 0
);

-- =====================================================================
--  الترميز
-- =====================================================================

-- تطبيع اسم المشروع للمطابقة: «ZL.Tours» = «ZL Tours» = «zl-tours»
create or replace function public.archive_norm(p text)
returns text language sql immutable as $$
  select lower(regexp_replace(coalesce(p, ''), '[[:space:]._/\\()-]+', '', 'g'));
$$;

-- رمز المشروع: من app_settings (archive_codes.projects) ← الافتراضي ← أول 3 أحرف لاتينية
create or replace function public.archive_project_code(p_project text)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_map jsonb;
  v_key text;
  v_val text;
  v_n   text := public.archive_norm(p_project);
  v_c   text;
begin
  if v_n in ('', 'عام', 'بدونمشروع') then return 'GEN'; end if;
  select s.value -> 'projects' into v_map from public.app_settings s where s.key = 'archive_codes';
  if v_map is not null and jsonb_typeof(v_map) = 'object' then
    for v_key, v_val in select e.key, upper(trim(e.value #>> '{}')) from jsonb_each(v_map) e loop
      if public.archive_norm(v_key) = v_n and v_val ~ '^[A-Z0-9]{2,5}$' then return v_val; end if;
    end loop;
  end if;
  v_c := case v_n
    when 'zltours'      then 'ZLT'
    when 'seemprime'    then 'SEM'
    when 'qanif'        then 'QNF'
    when 'jazchocolate' then 'JAZ'
    when 'homera'       then 'HOM'
    when 'eatplus'      then 'EAT'
  end;
  if v_c is not null then return v_c; end if;
  v_c := upper(left(regexp_replace(p_project, '[^A-Za-z]', '', 'g'), 3));
  if v_c = '' then return 'PRJ'; end if;      -- اسم بلا أحرف لاتينية: يُحدَّد رمزه من «تخصيص النظام»
  return rpad(v_c, 3, 'X');
end $$;

-- رمز التصنيف (وإن لم يكن التصنيف معروفاً يُؤخذ من المصدر)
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

-- الرقم التالي (ذري): قفل صف السنة في archive_counters داخل نفس المعاملة
create or replace function public.next_archive_code(p_project text, p_category text, p_source text, p_at timestamptz)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  v_year int := extract(year from (coalesce(p_at, now()) at time zone 'Asia/Riyadh'))::int;
  v_n    int;
begin
  insert into public.archive_counters as c (year, last) values (v_year, 1)
  on conflict (year) do update set last = c.last + 1
  returning c.last into v_n;
  return format('GCC-%s-%s-%s-%s',
    public.archive_project_code(p_project),
    public.archive_category_code(p_category, p_source),
    v_year,
    case when v_n > 9999 then v_n::text else lpad(v_n::text, 4, '0') end);
end $$;

-- =====================================================================
--  ثوابت الصف (Trigger): الرقم، السرية، الامتداد، الحذف، الرافع
-- =====================================================================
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

drop trigger if exists file_index_guard_trg on public.file_index;
create trigger file_index_guard_trg
  before insert or update on public.file_index
  for each row execute function public.file_index_guard();

-- =====================================================================
--  الصلاحيات
-- =====================================================================

-- استدعاء من الخادم بمفتاح service role (المزامنة، Google Drive، الكرون) أو من SQL Editor
create or replace function public.is_service_call()
returns boolean language sql stable as $$
  select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or (auth.jwt() is null and session_user not in ('authenticator', 'anon', 'authenticated'));
$$;

-- هل يحق للمستخدم الحالي قراءة صف بهذه البيانات؟ (نفس منطق سياسة القراءة)
create or replace function public.can_read_index(p_project text, p_conf text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member()
    and public.perm_level('archive') >= 1
    and (coalesce(p_conf, '') <> 'finance' or public.perm_level('finance') >= 1)
    and (not public.client_limited() or coalesce(p_project, '') = any(public.my_projects()));
$$;

-- هل يحق للمستخدم الحالي تسجيل/تعديل ملف من هذا المصدر؟ (مطابقة لصلاحيات الرفع الحالية)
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

-- =====================================================================
--  الكتابة: upsert آمن للتكرار على (source, source_ref)
--  يُرجع الصف + "_inserted": true/false
-- =====================================================================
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

-- ---------- المزامنة ----------
-- ما شوهد في كل تشغيل مزامنة (لاكتشاف الملفات التي اختفت من مصدرها) — يُمسح بعد انتهاء التشغيل
create table if not exists public.archive_sync_seen (
  run_id     text not null,
  source     text not null,
  source_ref text not null,
  primary key (run_id, source, source_ref)
);

-- دفعة (للمزامنة): يُرجع {inserted, updated, unchanged, errors:[…], inserted_rows:[…]}
-- p_run: معرّف تشغيل المزامنة — يُسجَّل كل صف شوهد فيه (من الخادم فقط)
drop function if exists public.file_index_upsert_many(jsonb);
create or replace function public.file_index_upsert_many(p jsonb, p_run text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_item jsonb;
  v_res  jsonb;
  v_ins  int := 0;
  v_upd  int := 0;
  v_same int := 0;
  v_err  jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
begin
  if p_run is not null and not public.is_service_call() then
    raise exception 'المزامنة من الخادم فقط' using errcode = '42501';
  end if;
  for v_item in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    begin
      v_res := public.file_index_upsert(v_item);
      if (v_res ->> '_inserted')::boolean then
        v_ins := v_ins + 1;
        v_rows := v_rows || jsonb_build_object('archive_code', v_res ->> 'archive_code', 'name', v_res ->> 'name',
                    'source', v_res ->> 'source', 'project', v_res ->> 'project', 'drive_path', v_res ->> 'drive_path',
                    'uploaded_by_name', v_res ->> 'uploaded_by_name');
      elsif (v_res ->> '_changed')::boolean then v_upd := v_upd + 1;
      else v_same := v_same + 1;
      end if;
      if p_run is not null then
        insert into public.archive_sync_seen (run_id, source, source_ref)
        values (p_run, v_item ->> 'source', v_item ->> 'source_ref') on conflict do nothing;
      end if;
    exception when others then
      v_err := v_err || jsonb_build_object('source', v_item ->> 'source', 'source_ref', v_item ->> 'source_ref', 'error', sqlerrm);
      -- صف فشل تحديثه شوهد فعلاً في مصدره: لا يُعلَّم «محذوف» آخر التشغيل
      if p_run is not null then
        insert into public.archive_sync_seen (run_id, source, source_ref)
        values (p_run, coalesce(v_item ->> 'source', ''), coalesce(v_item ->> 'source_ref', '')) on conflict do nothing;
      end if;
    end;
  end loop;
  return jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'unchanged', v_same, 'errors', v_err, 'inserted_rows', v_rows);
end $$;

-- آخر التشغيل: الصفوف الفعّالة من هذه المصادر التي لم تُشاهد = اختفت من مصدرها → «محذوف»
create or replace function public.file_index_mark_missing(p_run text, p_sources text[], p_by text default 'مزامنة الفهرس')
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_rows jsonb;
begin
  if not public.is_service_call() then
    raise exception 'المزامنة من الخادم فقط' using errcode = '42501';
  end if;
  with gone as (
    update public.file_index f
       set status = 'deleted', deleted_at = now(), deleted_by = coalesce(p_by, 'مزامنة الفهرس')
     where f.status = 'active'
       and f.source = any(p_sources)
       and not exists (select 1 from public.archive_sync_seen s
                       where s.run_id = p_run and s.source = f.source and s.source_ref = f.source_ref)
    returning f.archive_code, f.name, f.source, f.project
  )
  select coalesce(jsonb_agg(to_jsonb(gone)), '[]'::jsonb) into v_rows from gone;
  delete from public.archive_sync_seen where run_id = p_run;
  return jsonb_build_object('deleted', jsonb_array_length(v_rows), 'rows', v_rows);
end $$;

-- صلاحيات الدوال
do $$
declare f text;
begin
  foreach f in array array['archive_project_code(text)','next_archive_code(text,text,text,timestamptz)',
                           'file_index_guard()','can_read_index(text,text)','can_write_index(text,text,text)',
                           'is_service_call()','file_index_upsert(jsonb)','file_index_upsert_many(jsonb,text)',
                           'file_index_mark_missing(text,text[],text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
  end loop;
end $$;
-- العدّاد والتوليد داخليان فقط (عبر الـ trigger)
revoke all on function public.next_archive_code(text,text,text,timestamptz) from authenticated;
grant execute on function public.archive_project_code(text)       to authenticated;
grant execute on function public.can_read_index(text,text)        to authenticated;
grant execute on function public.file_index_upsert(jsonb)         to authenticated;
grant execute on function public.file_index_upsert_many(jsonb,text) to authenticated;

-- =====================================================================
--  RLS
-- =====================================================================
alter table public.file_index       enable row level security;
alter table public.archive_counters enable row level security;
alter table public.archive_sync_seen enable row level security;
revoke all on public.file_index       from anon;
revoke all on public.archive_counters from anon, authenticated;
revoke all on public.archive_sync_seen from anon, authenticated;
-- القراءة فقط مباشرة؛ الكتابة عبر file_index_upsert
revoke all on public.file_index from authenticated;
grant select on public.file_index to authenticated;

drop policy if exists file_index_read on public.file_index;
-- الأعضاء الفعّالون بصلاحية الأرشيف؛ العميل لمشروعه فقط؛ ملفات المالية لمن يملك صلاحية المالية
create policy file_index_read on public.file_index for select to authenticated using (
  public.is_member()
  and (select public.perm_level('archive')) >= 1
  and (confidentiality <> 'finance' or (select public.perm_level('finance')) >= 1)
  and (not (select public.client_limited()) or project = any((select public.my_projects())::text[]))
);

-- رموز المشاريع (archive_codes) تُعدّل من «تخصيص النظام» فقط
create or replace function public.can_write_setting(p_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member() and case
    when p_key in ('permissions', 'finance_access') then public.has_ability('permissions')
    when p_key in ('branding', 'notify', 'drive_oauth', 'archive_codes') then public.perm_level('settings') >= 2
    else true
  end;
$$;

commit;
