-- =====================================================================
--  الحضور التلقائي اليومي (9:00 ص)
--  ينشئ جدول جلسات الدخول user_sessions إن لم يكن موجوداً، حتى تُسجَّل فيه
--  المهمة المجدولة /api/cron/daily-attendance حضور الموظفين يومياً.
--  آمن للتكرار ولا يحذف أي بيانات. إذا كان 2026-11-activity.sql مطبّقاً فلا يغيّر شيئاً.
--  لا يُنشئ أي سياسة قراءة: الجدول مغلق (RLS بلا سياسات) حتى يُشغَّل 2026-11-activity.sql
--  الذي يضيف سياسة القراءة للأعضاء. (النسخة السابقة كانت تُنشئ user_sessions_open_read مفتوحة
--  للجميع إن شُغّلت قبل ملفات الحماية، ولا يحذفها أي ملف لاحق — انظر 2026-11-29-security-hardening.sql)
-- =====================================================================
create table if not exists public.user_sessions (
  id            uuid primary key default gen_random_uuid(),
  user_email    text        default '',
  user_name     text        default '',
  started_at    timestamptz default now(),
  last_seen_at  timestamptz default now(),
  ended_at      timestamptz,
  device        text        default ''
);
create index if not exists user_sessions_started_idx on public.user_sessions (started_at desc);
create index if not exists user_sessions_user_idx    on public.user_sessions (user_email, started_at desc);
alter table public.user_sessions enable row level security;
revoke all on public.user_sessions from anon;
-- الكتابة من المهمة المجدولة بمفتاح الخدمة (يتجاوز RLS)، والقراءة من سياسة 2026-11-activity.sql
