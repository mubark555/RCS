-- =====================================================================
--  معاينة فهرس الأرشيف (قراءة فقط — لا يغيّر شيئاً)
--  كم ملف/رابط موجود أصلاً في النظام وسيدخل الفهرس الموحّد عند تشغيل
--  2026-11-29-file-index-autofill.sql ثم «مزامنة الفهرس»، مقسّماً حسب المصدر والمشروع.
--  يعمل قبل الـ migration وبعده. شغّله من Supabase ← SQL Editor.
--  (ملفات Google Drive المرفوعة مباشرة من Drive تُعدّ في مرحلة Drive من زر المزامنة، لا هنا.)
-- =====================================================================

with f as (
  select case
           when coalesce(kind, '') = 'drive' then 'drive'
           when coalesce(ref, '') ~ '^(invoice|payment):' or coalesce(category, '') in ('مالية', 'فواتير') then 'finance'
           when coalesce(kind, '') = 'link' then 'link'
           when coalesce(task_id, '') <> '' or coalesce(category, '') = 'مرفق مهمة' then 'task_attachment'
           when coalesce(category, '') = 'ملف مشروع' then 'project_file'
           else 'archive' end as source,
         coalesce(nullif(project, ''), '—') as project
  from public.files
),
tc as (
  select 'task_comment' as source, coalesce(nullif(t.project, ''), '—') as project
  from public.task_comments c
  left join public.tasks t on t.id::text = c.task_id::text
  cross join lateral jsonb_array_elements(case when jsonb_typeof(c.attachments) = 'array' then c.attachments else '[]'::jsonb end) a(v)
  where coalesce(a.v ->> 'path', a.v ->> 'name', '') <> ''
),
ch as (
  select 'chat' as source, coalesce(nullif(p.name, ''), '—') as project
  from public.chat_messages m
  left join public.projects p on m.channel = 'project:' || p.id::text
  cross join lateral jsonb_array_elements(case when jsonb_typeof(m.attachments) = 'array' then m.attachments else '[]'::jsonb end) a(v)
  where coalesce(a.v ->> 'path', a.v ->> 'name', '') <> ''
),
ml as (
  select 'meeting' as source, coalesce(nullif(m.project, ''), '—') as project
  from public.meetings m
  cross join lateral jsonb_array_elements(case when jsonb_typeof(m.links) = 'array' then m.links else '[]'::jsonb end) l(v)
  where coalesce(l.v ->> 'url', '') ~ '^https?://'
),
tl as (
  select 'task_link' as source, coalesce(nullif(t.project, ''), '—') as project
  from public.tasks t
  cross join lateral jsonb_array_elements(case when jsonb_typeof(t.links) = 'array' then t.links else '[]'::jsonb end) l(v)
  where coalesce(l.v ->> 'url', '') ~ '^https?://'
),
allrows as (
  select * from f union all select * from tc union all select * from ch union all select * from ml union all select * from tl
)
-- 1) حسب المصدر
select 'المصدر' as "التقسيم", source as "القيمة", count(*) as "العدد" from allrows group by source
union all
select 'المجموع', 'الكل', count(*) from allrows
union all
-- 2) حسب المشروع («—» = بلا مشروع)
select 'المشروع', project, count(*) from allrows group by project
union all
-- 3) الموجود حالياً في الفهرس (إن كان مفعّلاً)
select 'في الفهرس الآن', coalesce(source, '—'), count(*) from public.file_index where status = 'active' group by source
order by 1, 3 desc;
