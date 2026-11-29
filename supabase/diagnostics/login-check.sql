-- =====================================================================
--  فحص بيانات الدخول (قراءة فقط — لا يغيّر شيئاً)
--  شغّله من Supabase ← SQL Editor. كل استعلام يجب أن يرجع 0 صفوف؛ أي صف = موظف قد لا يقدر يدخل
--  أو يرى النظام فاضياً، والعمود "fix" يقول ماذا تفعل.
-- =====================================================================

-- 1) بريد فيه مسافة/محرف خفي/أحرف كبيرة (المطابقة في قاعدة البيانات تحذف المسافات العادية فقط)
select name, email, 'صحّح البريد من قسم الفريق (احذفه واكتبه من جديد)' as fix
from public.users
where coalesce(email, '') <> ''
  and (email ~ '[[:space:]]|[ ​-‏‪-‮⁠-⁤⁦-⁩﻿]' or email <> lower(email));

-- 2) بريد مكرر لأكثر من شخص (الدخول يختار أحدهما عشوائياً → صلاحيات واسم خاطئ)
select lower(trim(email)) as email, string_agg(name, ' / ') as people, 'لكل شخص بريد مختلف' as fix
from public.users where coalesce(trim(email), '') <> ''
group by 1 having count(*) > 1;

-- 3) موظف نشط بلا بريد (لا يقدر يطلب رمز دخول)
select name, role, 'أضف بريده من قسم الفريق' as fix
from public.users where coalesce(trim(email), '') = '' and coalesce(status, 'active') <> 'suspended';

-- 4) موظف نشط ليس له حساب دخول بعد في auth.users (لم يدخل أبداً): يعمل طبيعياً ما دام التسجيل مفتوحاً
--    في Supabase. إن أُقفل التسجيل (Allow new users to sign up = off) فلن يقدر يدخل حتى تُرسل له دعوة.
select u.name, u.email, 'لم يدخل بعد — إن كان التسجيل مقفلاً: Authentication ← Users ← Invite user' as fix
from public.users u
where coalesce(trim(u.email), '') <> '' and coalesce(u.status, 'active') <> 'suspended'
  and not exists (select 1 from auth.users a where lower(trim(a.email)) = lower(trim(u.email)));

-- 5) أعضاء (نطاق «ما يخصّه فقط») غير مرتبطين بأي مشروع → يرون النظام فاضياً
--    (المدير نطاقه «كل المشاريع» افتراضياً. التخصيص في app_settings.permissions قد يغيّر النطاق)
select u.name, u.role, 'أضفه لمشروع من صفحة المشاريع، أو غيّر نطاقه إلى «كل المشاريع» من الصلاحيات' as fix
from public.users u
where u.role in ('member', 'client') and coalesce(u.status, 'active') <> 'suspended'
  and coalesce((select s.value -> u.id::text ->> 'scope' from public.app_settings s where s.key = 'permissions'), 'own') <> 'all'
  and not exists (
    select 1 from public.projects p,
      lateral (select coalesce(case when jsonb_typeof(u.aliases) = 'array' then array(select jsonb_array_elements_text(u.aliases)) end, '{}') || array[u.name]) n(names)
    where p.manager = any(n.names) or p.client = any(n.names)
       or (jsonb_typeof(p.members)  = 'array' and p.members  ?| n.names)
       or (jsonb_typeof(p.managers) = 'array' and p.managers ?| n.names)
       or (jsonb_typeof(p.clients)  = 'array' and p.clients  ?| n.names))
  and not (jsonb_typeof(u.projects) = 'array' and jsonb_array_length(u.projects) > 0)
  and coalesce(u.project, '') = '';

-- 6) حسابات موقوفة (للتأكد أنها مقصودة)
select name, email, 'موقوف — يرى «حسابك موقوف» عند الدخول' as fix from public.users where status = 'suspended';
