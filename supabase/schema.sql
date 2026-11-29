-- =====================================================================
--  نظام إدارة مشروع سيم برايم — مخطط قاعدة البيانات
--  شغّل هذا الملف في Supabase > SQL Editor
-- =====================================================================

-- امتداد توليد UUID
create extension if not exists "pgcrypto";

-- ------------------------- جدول المهام -------------------------
create table if not exists public.tasks (
  id              uuid primary key default gen_random_uuid(),
  order_index     int          default 0,
  activity        text         default '',
  project         text         default '',
  task            text         not null,
  priority        text         default 'High',
  status          text         default 'Not Started',
  assigned_to     text         default '',
  due_date        date,
  waiting_on      text         default '',
  blocker         text         default '',
  approval_status text         default '',
  notes           text         default '',
  health          text         default 'On Track',
  created_at      timestamptz  default now()
);

create index if not exists tasks_project_idx on public.tasks (project);
create index if not exists tasks_status_idx  on public.tasks (status);

-- ------------------------- جدول الاجتماعات -------------------------
create table if not exists public.meetings (
  id          uuid primary key default gen_random_uuid(),
  title       text        not null,
  project     text        default '',
  start_at    timestamptz not null,
  duration    int         default 30,        -- بالدقائق
  location    text        default '',        -- رابط اونلاين أو مكان
  attendees   text        default '',
  agenda      text        default '',
  status      text        default 'Scheduled', -- Scheduled / Done / Cancelled
  created_at  timestamptz default now()
);

create index if not exists meetings_start_idx on public.meetings (start_at);

-- ------------------------- جدول الملفات (الأرشيف) -------------------------
create table if not exists public.files (
  id          uuid primary key default gen_random_uuid(),
  name        text        not null,   -- الاسم الأصلي
  path        text        not null,   -- المسار داخل bucket التخزين
  size        bigint      default 0,
  mime        text        default '',
  project     text        default '',
  category    text        default '',
  note        text        default '',
  created_at  timestamptz default now()
);

create index if not exists files_project_idx on public.files (project);

-- ------------------------- المشاريع -------------------------
create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  order_index int         default 0,
  name        text        not null,
  description text        default '',
  manager     text        default '',   -- مدير المشروع (اسم مستخدم)
  client      text        default '',   -- العميل (اسم مستخدم)
  color       text        default '#e05a50',
  status      text        default 'نشط',
  created_at  timestamptz default now()
);

-- ------------------------- مؤشرات الأداء -------------------------
create table if not exists public.kpis (
  id          uuid primary key default gen_random_uuid(),
  order_index int         default 0,
  name        text        not null,
  category    text        default '',
  unit        text        default '',
  current     numeric     default 0,
  target      numeric     default 0,
  up          boolean     default true,
  trend       text        default '',
  created_at  timestamptz default now()
);

-- ------------------------- الإشعارات -------------------------
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  kind        text        default 'update',   -- create | update | delete | info
  entity      text        default '',          -- مشروع | مهمة | مستخدم | مستهدف | اجتماع
  title       text        not null,
  body        text        default '',
  read        boolean     default false,
  created_at  timestamptz default now()
);
create index if not exists notifications_created_idx on public.notifications (created_at desc);
alter table public.notifications add column if not exists recipient text;  -- معرّف المستخدم المستلم (الجرس لكل موظف)
create index if not exists notifications_recipient_idx on public.notifications (recipient, created_at desc);

-- ------------------------- إعدادات النظام (مفتاح/قيمة) -------------------------
create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb       default '{}'::jsonb,
  updated_at timestamptz default now()
);

-- ------------------------- الفواتير (فيوليت ← سيم برايم) -------------------------
create table if not exists public.invoices (
  id          uuid primary key default gen_random_uuid(),
  order_index int         default 0,
  number      text        default '',          -- رقم الفاتورة
  provider    text        default 'فيوليت',     -- مُصدِر الفاتورة
  payer       text        default 'سيم برايم',   -- الجهة الدافعة
  project     text        default '',           -- المشروع المرتبط (اختياري)
  kpi_id      text        default '',           -- مؤشر الأداء المرتبط (اختياري)
  amount      numeric     default 0,
  currency    text        default 'ريال',
  issue_date  date,
  due_date    date,
  status      text        default 'مسودة',      -- مسودة | مُرسلة | مدفوعة | ملغاة
  note        text        default '',
  created_at  timestamptz default now()
);
create index if not exists invoices_project_idx on public.invoices (project);
create index if not exists invoices_due_idx     on public.invoices (due_date);

-- ------------------------- المدفوعات (سداد الفواتير) -------------------------
create table if not exists public.payments (
  id          uuid primary key default gen_random_uuid(),
  invoice_id  uuid        references public.invoices(id) on delete cascade,
  amount      numeric     default 0,
  date        date,
  method      text        default 'تحويل بنكي', -- تحويل بنكي | شيك | نقدي | أخرى
  note        text        default '',
  created_at  timestamptz default now()
);
create index if not exists payments_invoice_idx on public.payments (invoice_id);

-- ------------------------- سجل الأنشطة -------------------------
create table if not exists public.activity (
  id          uuid primary key default gen_random_uuid(),
  actor       text        default '',           -- من نفّذ الإجراء
  action      text        default 'update',      -- create | update | delete
  entity      text        default '',            -- مهمة | مشروع | فاتورة …
  label       text        default '',            -- اسم/عنوان العنصر المتأثر
  created_at  timestamptz default now()
);
create index if not exists activity_created_idx on public.activity (created_at desc);

-- ------------------------- المستخدمون -------------------------
create table if not exists public.users (
  id          uuid primary key default gen_random_uuid(),
  order_index int         default 0,
  name        text        not null,
  role        text        default 'member',  -- manager | member | client
  title       text        default '',
  project     text        default '',        -- المشروع المرتبط (للعميل)
  email       text        default '',
  created_at  timestamptz default now()
);

-- ------------------------- أعمدة إضافية -------------------------
alter table public.tasks    add column if not exists holder   text  default '';
alter table public.tasks    add column if not exists handoffs jsonb default '[]'::jsonb;
alter table public.meetings add column if not exists attendees jsonb default '[]'::jsonb;
alter table public.meetings add column if not exists links     jsonb default '[]'::jsonb;
alter table public.meetings add column if not exists minutes   text  default '';
alter table public.tasks    add column if not exists links     jsonb default '[]'::jsonb;
alter table public.files    add column if not exists kind text default 'file'; -- file | link
alter table public.files    add column if not exists url  text default '';
alter table public.files    alter column path drop not null;   -- الروابط بلا مسار تخزين
-- ربط المستهدفات بالمشاريع + الرؤية (عامة/خاصة) + الموظفون المسؤولون
alter table public.kpis     add column if not exists project    text  default '';            -- المشروع المرتبط ('' = عام على مستوى الوكالة)
alter table public.kpis     add column if not exists visibility text  default 'private';     -- public (يظهر للعملاء) | private (داخلي)
alter table public.kpis     add column if not exists assignees  jsonb default '[]'::jsonb;   -- الموظفون المسؤولون

-- ===== مزامنة المخطط مع نموذج التطبيق الحالي (آمنة للتكرار) =====
-- المهام: سلسلة الموافقات + وقت الإكمال (للأرشفة)
alter table public.tasks    add column if not exists chain        jsonb default '[]'::jsonb;
alter table public.tasks    add column if not exists completed_at timestamptz;
alter table public.tasks    add column if not exists order_index  int   default 0;

-- الاجتماعات: القرارات/المهام الناتجة
alter table public.meetings add column if not exists action_items jsonb default '[]'::jsonb;
-- تكرار الاجتماعات: كل موعد صف مستقل يجمعها series_id
alter table public.meetings add column if not exists series_id      text  default null;
alter table public.meetings add column if not exists recurrence     text  default 'none'; -- none/daily/weekdays/weekly/biweekly/monthly
alter table public.meetings add column if not exists recurrence_end jsonb default null;   -- {endType, count, until}
create index if not exists meetings_series_idx on public.meetings (series_id);
-- صاحب المهمة (لسحبها للتعديل)
alter table public.tasks    add column if not exists created_by text default '';

-- المشاريع: شعار + تعدد المدراء/العملاء/الأعضاء
alter table public.projects add column if not exists logo     text  default '';
alter table public.projects add column if not exists managers jsonb default '[]'::jsonb;
alter table public.projects add column if not exists clients  jsonb default '[]'::jsonb;
alter table public.projects add column if not exists members  jsonb default '[]'::jsonb;

-- المستخدمون: رقم الجوال + المشاريع المرتبطة (تعدّد للعميل)
alter table public.users    add column if not exists phone    text  default '';
alter table public.users    add column if not exists projects jsonb default '[]'::jsonb;

-- الدفعة 1: دورة العمل والاعتماد + المخرجات + المرفقات (انظر supabase/migrations/2026-09-batch1.sql)
alter table public.tasks    add column if not exists deliverable  text        default '';
alter table public.tasks    add column if not exists progress     int         default 0;
alter table public.tasks    add column if not exists on_hold      boolean     default false;
alter table public.tasks    add column if not exists resolve_date date;
alter table public.tasks    add column if not exists ready_at     timestamptz;
alter table public.tasks    add column if not exists ready_by     text        default '';
alter table public.tasks    add column if not exists reviewed_at  timestamptz;
alter table public.tasks    add column if not exists reviewed_by  text        default '';
alter table public.tasks    add column if not exists review_note  text        default '';
alter table public.tasks    add column if not exists reviews      jsonb       default '[]'::jsonb;
alter table public.projects add column if not exists deliverables jsonb       default '[]'::jsonb;
alter table public.files    add column if not exists task_id      text        default '';

-- الدفعة 2: نطاق العمل + فترة/مصدر المؤشرات + مرفقات المالية (انظر supabase/migrations/2026-09-batch2.sql)
alter table public.projects add column if not exists scope       text default '';
alter table public.kpis     add column if not exists period_type text default 'quarter';
alter table public.kpis     add column if not exists period      text default '';
alter table public.kpis     add column if not exists source      text default '';
alter table public.files    add column if not exists ref         text default '';

-- الدفعة 3: ربط المهمة بمحضر الاجتماع (انظر supabase/migrations/2026-09-batch3.sql)
alter table public.tasks    add column if not exists meeting_id  text default '';

-- الدفعة 4: دورة حياة الاجتماع + بيانات الفريق (انظر supabase/migrations/2026-10-batch4.sql)
alter table public.meetings add column if not exists present       jsonb       default '[]'::jsonb;
alter table public.meetings add column if not exists created_by    text        default '';
alter table public.meetings add column if not exists ended_at      timestamptz;
alter table public.meetings add column if not exists ended_by      text        default '';
alter table public.meetings add column if not exists approved_at   timestamptz;
alter table public.meetings add column if not exists approved_by   text        default '';
alter table public.meetings add column if not exists emailed_at    timestamptz;
alter table public.meetings add column if not exists emailed_count int         default 0;
alter table public.meetings add column if not exists email_error   text        default '';
alter table public.users    add column if not exists status     text default 'active';
alter table public.users    add column if not exists department text default '';
alter table public.users    add column if not exists reports_to text default '';
alter table public.users    add column if not exists start_date date;
alter table public.users    add column if not exists notes      text default '';

-- ------------------------- شات الملاحظات تحت كل مهمة -------------------------
create table if not exists public.task_comments (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid        not null references public.tasks(id) on delete cascade,
  author      text        default '',
  author_role text        default '',     -- manager | member | client
  body        text        default '',
  attachments jsonb       default '[]'::jsonb,  -- [{name, size, mime, path}]
  created_at  timestamptz default now()
);

create index if not exists task_comments_task_idx on public.task_comments (task_id, created_at);

-- تفعيل التحديث الفوري (Realtime) للشات
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_comments'
  ) then
    alter publication supabase_realtime add table public.task_comments;
  end if;
exception when undefined_object then null;  -- لا توجد publication (بيئة غير Supabase)
end $$;

-- ------------------------- فهرس وأرشفة الملفات -------------------------
-- سجل موحّد لكل ملف في GCC برقم أرشفة ثابت GCC-<مشروع>-<تصنيف>-<سنة>-<تسلسل>
-- الترقيم والصلاحيات والكتابة (file_index_upsert) في: supabase/migrations/2026-11-28-file-index.sql
alter table public.files add column if not exists uploaded_by       text default '';
alter table public.files add column if not exists uploaded_by_email text default '';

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
  checksum          text        default '',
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

-- عدّاد التسلسل السنوي لأرقام الأرشفة
create table if not exists public.archive_counters (
  year int primary key,
  last int not null default 0
);

-- ما شوهد في كل تشغيل لمزامنة الفهرس (مؤقت — يُمسح بعد انتهاء التشغيل)
create table if not exists public.archive_sync_seen (
  run_id     text not null,
  source     text not null,
  source_ref text not null,
  primary key (run_id, source, source_ref)
);

-- =====================================================================
--  سياسات الوصول (RLS)
--  الجداول مغلقة افتراضياً (RLS مفعّل). سياسات الوصول للأعضاء الفعّالين فقط
--  في الملف: supabase/migrations/2026-11-security.sql
--  ⚠️ شغّله بعد هذا الملف وبعد بقية ملفات migrations — بدونه لن يقرأ النظام أي بيانات.
-- =====================================================================
alter table public.tasks    enable row level security;
alter table public.meetings enable row level security;
alter table public.files    enable row level security;
alter table public.projects enable row level security;
alter table public.users    enable row level security;
alter table public.kpis     enable row level security;
alter table public.notifications enable row level security;
alter table public.app_settings enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;
alter table public.activity enable row level security;
alter table public.task_comments enable row level security;
alter table public.file_index enable row level security;
alter table public.archive_counters enable row level security;
alter table public.archive_sync_seen enable row level security;

-- =====================================================================
--  التخزين (Storage): أنشئ bucket باسم archive
-- =====================================================================
insert into storage.buckets (id, name, public)
values ('archive', 'archive', false)
on conflict (id) do nothing;

-- سياسة التخزين (للأعضاء فقط) في: supabase/migrations/2026-11-security.sql
