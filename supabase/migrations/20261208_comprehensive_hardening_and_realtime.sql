-- =============================================================================
--  Class 10T4 — Comprehensive Security Hardening, Performance & Realtime Migration
--  File: supabase/migrations/20261208_comprehensive_hardening_and_realtime.sql
--
--  100% idempotent migration closing all audited Postgres/RLS/Trigger/Realtime gaps:
--    [C1] Drops legacy permissive `"public read"`, `"public insert"`, `"public update"`
--         policies on `public.class_state`, revokes unused `authenticated` grants
--         (`DELETE` on `class_state`, `UPDATE` on `class_photos`, `INSERT/UPDATE/DELETE`
--         on `profiles`), safely backfills `class10t4_accounts_v1` into
--         `private.account_credentials`, and deletes the legacy credentials row from
--         `public.class_state` and `private.class_state_history`.
--    [C2] Locks `contentResetAt` inside `guard_class_state_mutation()` for all
--         non-teachers AND updates `preserve_content_reset_at()` so GVCN
--         (`app_is_teacher()`) and `service_role` can freely set/lower/restore
--         `contentResetAt` while stale non-teacher clients keep `old_reset`.
--    [H1] Drops unprotected legacy `public.app_verify_teacher_invite(text)` RPC.
--    [H2] Creates `public.class_feedback` with strict per-author / GVCN RLS so
--         private/anonymous feedback never leaks through shared `class_state`.
--    [H3 + Perf #3/#5] Installs `app_class_state_strip` BEFORE INSERT/UPDATE trigger
--         on `public.class_state` (stripping student PII & `feedback` from shared
--         JSONB); optimizes `guard_class_state_mutation()` to O(N) with equality
--         short-circuits & hash-join `LEFT JOIN`/`FULL JOIN` on `id`; freezes GVCN
--         announcement core fields & forbids non-teacher `authorRole: 'teacher'`
--         inserts; locks existing `students[]` core fields, `tasks`, `schedule`,
--         `seating`, `dutyLogs`, `deletedItemIds`, `deletedDriveFileIds`, and
--         `customPositionPresets` for non-officers; restricts student `polls`
--         mutations strictly to their own vote; locks full core fields of approved
--         entries for all non-teachers and prevents entry ID duplication.
--    [M2] Ensures GVCN-only `public.app_admin_update_member(...)` RPC exists.
--    [M5 + Drive #3] Derives/enforces `class_photos.uploader_role` from
--         `public.profiles.role` inside `trg_guard_class_photos_owner`; restricts
--         `class_photos` INSERT `image_url`/`drive_url` to Google Drive /
--         `googleusercontent.com` HTTPS domains; adds `public.class_photos` and
--         `public.class_state` to `supabase_realtime` publication idempotently;
--         enables `REPLICA IDENTITY FULL` on `public.class_photos`; creates
--         composite `class_photos_created_at_id_desc_idx` and drops duplicate
--         `class_photos_drive_file_id_idx`.
--    [L1] Revokes `EXECUTE` on all trigger functions in `public`/`private` from
--         `PUBLIC, anon, authenticated` and enables RLS on all `private.*` tables.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) [C1] Drop legacy permissive `class_state` policies, tighten grants,
--         backfill & purge `class10t4_accounts_v1`
-- -----------------------------------------------------------------------------
alter table public.class_state
  add column if not exists updated_by uuid;

alter table public.class_state enable row level security;

drop policy if exists "public read" on public.class_state;
drop policy if exists "public insert" on public.class_state;
drop policy if exists "public update" on public.class_state;
drop policy if exists "class_state public sync" on public.class_state;
drop policy if exists "teachers read" on public.class_state;
drop policy if exists "teachers write" on public.class_state;
drop policy if exists "teachers update" on public.class_state;
drop policy if exists "app state select" on public.class_state;
drop policy if exists "app state insert" on public.class_state;
drop policy if exists "app state update" on public.class_state;
drop policy if exists "class_state member select" on public.class_state;
drop policy if exists "class_state member insert" on public.class_state;
drop policy if exists "class_state member update" on public.class_state;

create policy "class_state member select" on public.class_state
  for select to authenticated
  using (id = 'class10t4' and public.app_is_member());

create policy "class_state member insert" on public.class_state
  for insert to authenticated
  with check (id = 'class10t4' and public.app_is_member());

create policy "class_state member update" on public.class_state
  for update to authenticated
  using (id = 'class10t4' and public.app_is_member())
  with check (id = 'class10t4' and public.app_is_member());

-- Least-privilege table grants for `authenticated` (`anon`/`public` keep ZERO access)
revoke all on table public.class_state from public, anon, authenticated;
grant select, insert, update on table public.class_state to authenticated;

revoke all on table public.class_photos from public, anon, authenticated;
grant select, insert, delete on table public.class_photos to authenticated;

revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;

-- Ensure `public.profiles` RLS policies allow own-profile read + GVCN full read
alter table public.profiles enable row level security;
drop policy if exists "profiles own select" on public.profiles;
drop policy if exists "profiles teacher all" on public.profiles;
drop policy if exists "app profiles select" on public.profiles;

create policy "profiles own select" on public.profiles
  for select to authenticated
  using (id = auth.uid());

create policy "profiles teacher all" on public.profiles
  for all to authenticated
  using (public.app_is_teacher())
  with check (public.app_is_teacher());

-- Idempotent verification & backfill of `class10t4_accounts_v1` into
-- `private.account_credentials`, then permanent removal of the legacy row.
do $$
declare
  reg_data jsonb;
begin
  select data
    into reg_data
    from public.class_state
   where id = 'class10t4_accounts_v1';

  if reg_data is not null and to_regclass('private.account_credentials') is not null then
    if jsonb_typeof(reg_data -> 'students') = 'array' then
      insert into private.account_credentials (
        account_id,
        kind,
        login_id,
        login_id_key,
        email,
        email_key,
        auth_user_id,
        password_hash,
        display_name,
        positions,
        custom_permissions,
        created_at,
        updated_at
      )
      select
        nullif(trim(s ->> 'studentId'), ''),
        'student',
        coalesce(nullif(trim(s ->> 'loginId'), ''), trim(s ->> 'studentId')),
        upper(regexp_replace(coalesce(nullif(trim(s ->> 'loginId'), ''), trim(s ->> 'studentId')), '\s+', '', 'g')),
        nullif(lower(trim(coalesce(s ->> 'email', ''))), ''),
        nullif(lower(trim(coalesce(s ->> 'email', ''))), ''),
        case
          when coalesce(s ->> 'authUserId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (s ->> 'authUserId')::uuid
          else null
        end,
        coalesce(s ->> 'passwordHash', ''),
        coalesce(nullif(trim(s ->> 'name'), ''), 'Học sinh'),
        coalesce(
          array(select jsonb_array_elements_text(coalesce(s -> 'positions', '[]'::jsonb))),
          '{}'::text[]
        ),
        coalesce(
          array(select jsonb_array_elements_text(coalesce(s -> 'customPermissions', '[]'::jsonb))),
          '{}'::text[]
        ),
        coalesce(nullif(s ->> 'createdAt', '')::timestamptz, now()),
        coalesce(nullif(s ->> 'updatedAt', '')::timestamptz, now())
      from jsonb_array_elements(reg_data -> 'students') as s
      where nullif(trim(s ->> 'studentId'), '') is not null
      on conflict do nothing;
    end if;

    if jsonb_typeof(reg_data -> 'teachers') = 'array' then
      insert into private.account_credentials (
        account_id,
        kind,
        login_id,
        login_id_key,
        email,
        email_key,
        auth_user_id,
        password_hash,
        display_name,
        subject_name,
        created_at,
        updated_at
      )
      select
        nullif(trim(t ->> 'teacherId'), ''),
        case when t ->> 'role' = 'subject_teacher' then 'subject_teacher' else 'teacher' end,
        coalesce(nullif(trim(t ->> 'loginId'), ''), trim(t ->> 'teacherId')),
        upper(regexp_replace(coalesce(nullif(trim(t ->> 'loginId'), ''), trim(t ->> 'teacherId')), '\s+', '', 'g')),
        nullif(lower(trim(coalesce(t ->> 'email', ''))), ''),
        nullif(lower(trim(coalesce(t ->> 'email', ''))), ''),
        case
          when coalesce(t ->> 'authUserId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (t ->> 'authUserId')::uuid
          else null
        end,
        coalesce(t ->> 'passwordHash', ''),
        coalesce(nullif(trim(t ->> 'name'), ''), 'Giáo viên'),
        nullif(trim(coalesce(t ->> 'subject', '')), ''),
        coalesce(nullif(t ->> 'createdAt', '')::timestamptz, now()),
        coalesce(nullif(t ->> 'updatedAt', '')::timestamptz, now())
      from jsonb_array_elements(reg_data -> 'teachers') as t
      where nullif(trim(t ->> 'teacherId'), '') is not null
      on conflict do nothing;
    end if;
  end if;

  delete from public.class_state
   where id = 'class10t4_accounts_v1';

  if to_regclass('private.class_state_history') is not null then
    delete from private.class_state_history
     where state_id = 'class10t4_accounts_v1';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2) [C2] Update `public.preserve_content_reset_at()` so GVCN / `service_role`
--         can freely modify/restore `contentResetAt` while stale non-teacher
--         clients preserve `old_reset` (forward poisoning rejected by guard)
-- -----------------------------------------------------------------------------
create or replace function public.preserve_content_reset_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_reset text;
  new_reset text;
begin
  if new.id <> 'class10t4' then
    return new;
  end if;

  -- `service_role`, direct DB migrations, and verified GVCN (`app_is_teacher()`)
  -- may freely advance, lower, clear, or restore `contentResetAt`.
  if auth.role() = 'service_role'
     or (auth.uid() is null and coalesce(auth.role(), '') not in ('anon', 'authenticated'))
     or public.app_is_teacher() then
    return new;
  end if;

  old_reset := nullif(btrim(coalesce(old.data ->> 'contentResetAt', '')), '');
  new_reset := nullif(btrim(coalesce(new.data ->> 'contentResetAt', '')), '');

  -- Heal stale non-teacher local caches missing or behind `old_reset`, while
  -- letting forward/malicious `contentResetAt` mutations reach
  -- `trg_guard_class_state_mutation` so they fail loudly.
  if old_reset is not null
     and (
       new.data -> 'contentResetAt' is null
       or jsonb_typeof(new.data -> 'contentResetAt') in ('null', 'string')
     )
     and (new_reset is null or new_reset < old_reset) then
    new.data := coalesce(new.data, '{}'::jsonb) || jsonb_build_object('contentResetAt', old_reset);
  end if;

  return new;
end $$;

drop trigger if exists trg_a_preserve_content_reset_at on public.class_state;
create trigger trg_a_preserve_content_reset_at
  before update on public.class_state
  for each row execute function public.preserve_content_reset_at();

-- -----------------------------------------------------------------------------
-- 3) [H1] Drop unprotected legacy `public.app_verify_teacher_invite(text)` RPC
-- -----------------------------------------------------------------------------
drop function if exists public.app_verify_teacher_invite(text);

-- -----------------------------------------------------------------------------
-- 4) [H2] Private/Anonymous Feedback Table (`public.class_feedback`) w/ Strict RLS
-- -----------------------------------------------------------------------------
create table if not exists public.class_feedback (
  id text primary key,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  author_name text not null default '',
  anonymous boolean not null default true,
  category text not null default 'suggestion'
    check (category in ('suggestion', 'question', 'praise', 'concern')),
  content text not null check (char_length(btrim(content)) between 1 and 4000),
  reply text,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists class_feedback_created_at_idx
  on public.class_feedback (created_at desc);

create index if not exists class_feedback_author_id_idx
  on public.class_feedback (author_id);

alter table public.class_feedback enable row level security;

drop policy if exists "app feedback select" on public.class_feedback;
drop policy if exists "app feedback insert" on public.class_feedback;
drop policy if exists "app feedback update" on public.class_feedback;
drop policy if exists "app feedback delete" on public.class_feedback;

create policy "app feedback select" on public.class_feedback
  for select to authenticated
  using (
    public.app_is_teacher()
    or (public.app_is_member() and author_id = auth.uid())
  );

create policy "app feedback insert" on public.class_feedback
  for insert to authenticated
  with check (
    public.app_is_member()
    and author_id = auth.uid()
  );

create policy "app feedback update" on public.class_feedback
  for update to authenticated
  using (public.app_is_teacher())
  with check (public.app_is_teacher());

create policy "app feedback delete" on public.class_feedback
  for delete to authenticated
  using (public.app_is_teacher());

revoke all on table public.class_feedback from public, anon, authenticated;
grant select, insert, update, delete on table public.class_feedback to authenticated;

-- -----------------------------------------------------------------------------
-- 5) [H3 + Perf #3/#5] Install `app_class_state_strip` BEFORE INSERT/UPDATE
--    trigger + O(N) hardened `public.guard_class_state_mutation()`
-- -----------------------------------------------------------------------------
create or replace function public.app_strip_private()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.data is not null and jsonb_typeof(new.data) = 'object' then
    -- Strip session-local keys & private/anonymous student feedback from shared `class_state`
    new.data := new.data - 'role' - 'currentStudentId' - 'feedback';

    -- Strip sensitive contact PII & teacher notes from shared `students[]`
    -- (O(1) short-circuit on UPDATE when `students` was not modified)
    if jsonb_typeof(new.data -> 'students') = 'array'
       and (
         tg_op <> 'UPDATE'
         or old.data is null
         or (new.data -> 'students') is distinct from (old.data -> 'students')
       ) then
      new.data := jsonb_set(
        new.data,
        '{students}',
        coalesce((
          select jsonb_agg(s - 'phone' - 'email' - 'address' - 'note' order by ord)
            from jsonb_array_elements(new.data -> 'students') with ordinality as t(s, ord)
        ), '[]'::jsonb)
      );
    end if;
  end if;

  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists app_class_state_strip on public.class_state;
create trigger app_class_state_strip
  before insert or update on public.class_state
  for each row execute function public.app_strip_private();

-- O(N) optimized & hardened `guard_class_state_mutation()`
create or replace function public.guard_class_state_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  is_officer boolean := false;
  my_sid text := null;
  allowed_vote_keys text[];
begin
  -- `service_role` (Edge Functions), direct DB migrations, & verified GVCN bypass
  if auth.role() = 'service_role'
     or (auth.uid() is null and coalesce(auth.role(), '') not in ('anon', 'authenticated'))
     or public.app_is_teacher() then
    return new;
  end if;

  if new.id = 'class10t4_accounts_v1' then
    raise exception 'Không có quyền sửa bảng tài khoản lớp.';
  end if;

  if new.id <> 'class10t4' then
    raise exception 'Không có quyền sửa bản ghi dữ liệu này (Fortress Guard).';
  end if;

  -- 1. O(1) lock on sensitive class-admin, reset-epoch, preset & financial keys (ALL non-teachers)
  if coalesce(new.data -> 'classInfo', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'classInfo', 'null'::jsonb)
     or coalesce(new.data -> 'accountsResetAt', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'accountsResetAt', 'null'::jsonb)
     or coalesce(new.data -> 'contentResetAt', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'contentResetAt', 'null'::jsonb)
     or coalesce(new.data -> 'fundTransactions', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'fundTransactions', '[]'::jsonb)
     or coalesce(new.data -> 'fundConfig', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'fundConfig', 'null'::jsonb)
     or coalesce(new.data -> 'fundPaid', '{}'::jsonb)
       is distinct from coalesce(old.data -> 'fundPaid', '{}'::jsonb)
     or coalesce(new.data -> 'fundCycleLabel', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'fundCycleLabel', 'null'::jsonb)
     or coalesce(new.data -> 'fundCycleAmount', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'fundCycleAmount', 'null'::jsonb)
     or coalesce(new.data -> 'registeredTeachers', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'registeredTeachers', '[]'::jsonb)
     or coalesce(new.data -> 'deletedStudentIds', '{}'::jsonb)
       is distinct from coalesce(old.data -> 'deletedStudentIds', '{}'::jsonb)
     or coalesce(new.data -> 'deletedTeacherIds', '{}'::jsonb)
       is distinct from coalesce(old.data -> 'deletedTeacherIds', '{}'::jsonb)
     or coalesce(new.data -> 'customPositionPresets', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'customPositionPresets', '[]'::jsonb)
  then
    raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
  end if;

  -- Resolve officer / subject_teacher flag & caller student ID once per update.
  -- Approved `subject_teacher` accounts may record study stamps (`entries`), edit
  -- schedule/tasks, and manage their own posts/resources, while remaining strictly
  -- bound by GVCN announcement locks, approved-entry locks (5c), and admin/fund locks (1).
  is_officer := public.app_is_class_officer()
    or (
      public.app_is_member()
      and exists (
        select 1
          from public.profiles p
         where p.id = auth.uid()
           and p.status = 'approved'
           and p.role = 'subject_teacher'
      )
    );
  if not is_officer then
    my_sid := nullif(trim(coalesce(public.app_my_student_id(), '')), '');
    if my_sid is null and to_regclass('private.account_credentials') is not null then
      select nullif(trim(coalesce(c.account_id, '')), '')
        into my_sid
        from private.account_credentials c
       where c.auth_user_id = auth.uid()
       limit 1;
    end if;
  end if;

  -- 2. `students[]` guard (O(1) short-circuit + O(N) hash join)
  if coalesce(new.data -> 'students', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'students', '[]'::jsonb) then
    if jsonb_typeof(old.data -> 'students') = 'array' then
      if jsonb_typeof(new.data -> 'students') <> 'array' then
        raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
      end if;

      if exists (
        with old_s as (
          select os ->> 'id' as id, os as elem
            from jsonb_array_elements(old.data -> 'students') os
        ),
        new_s as (
          select ns ->> 'id' as id, ns as elem
            from jsonb_array_elements(new.data -> 'students') ns
        )
        select 1
          from old_s
          full outer join new_s on new_s.id = old_s.id
         where
           -- No non-teacher may delete an existing student
           (old_s.id is not null and new_s.id is null)
           -- No non-teacher may alter officer positions or custom permissions
           or (
             old_s.id is not null
             and new_s.id is not null
             and (
               coalesce(new_s.elem -> 'position', 'null'::jsonb)
                 is distinct from coalesce(old_s.elem -> 'position', 'null'::jsonb)
               or coalesce(new_s.elem -> 'positions', '[]'::jsonb)
                 is distinct from coalesce(old_s.elem -> 'positions', '[]'::jsonb)
               or coalesce(new_s.elem -> 'customPermissions', '[]'::jsonb)
                 is distinct from coalesce(old_s.elem -> 'customPermissions', '[]'::jsonb)
             )
           )
           -- No non-teacher may insert a brand-new student with officer roles/grants
           or (
             old_s.id is null
             and new_s.id is not null
             and (
               nullif(trim(coalesce(new_s.elem ->> 'position', '')), '') is not null
               or (
                 jsonb_typeof(new_s.elem -> 'positions') = 'array'
                 and jsonb_array_length(new_s.elem -> 'positions') > 0
               )
               or (
                 jsonb_typeof(new_s.elem -> 'customPermissions') = 'array'
                 and jsonb_array_length(new_s.elem -> 'customPermissions') > 0
               )
             )
           )
           -- Regular students cannot alter existing students' core roster fields
           -- (code/gender/group/birthDate locked for all; name locked for all classmates)
           or (
             not is_officer
             and old_s.id is not null
             and new_s.id is not null
             and (
               coalesce(new_s.elem ->> 'code', '') is distinct from coalesce(old_s.elem ->> 'code', '')
               or coalesce(new_s.elem ->> 'gender', '') is distinct from coalesce(old_s.elem ->> 'gender', '')
               or coalesce(new_s.elem ->> 'group', '') is distinct from coalesce(old_s.elem ->> 'group', '')
               or coalesce(new_s.elem ->> 'birthDate', '') is distinct from coalesce(old_s.elem ->> 'birthDate', '')
               or (
                 (my_sid is null or old_s.id <> my_sid)
                 and coalesce(new_s.elem ->> 'name', '') is distinct from coalesce(old_s.elem ->> 'name', '')
               )
             )
           )
      ) then
        raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
      end if;
    end if;
  end if;

  -- 3. `announcements[]` guard (O(1) short-circuit + O(N) hash join):
  --    - Forbid deleting GVCN-authored announcements
  --    - Freeze core fields of GVCN-authored announcements (likes/acknowledgedBy/replies remain allowed)
  --    - Forbid non-teachers from inserting or promoting any announcement with `authorRole = 'teacher'`
  if coalesce(new.data -> 'announcements', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'announcements', '[]'::jsonb) then
    if jsonb_typeof(old.data -> 'announcements') = 'array'
       and jsonb_typeof(new.data -> 'announcements') <> 'array' then
      raise exception 'Không được phép xoá hoặc làm hỏng bảng thông báo lớp (Fortress Guard).';
    end if;

    if jsonb_typeof(new.data -> 'announcements') = 'array' then
      if exists (
        with old_a as (
          select oa ->> 'id' as id, oa as elem
            from jsonb_array_elements(coalesce(old.data -> 'announcements', '[]'::jsonb)) oa
        ),
        new_a as (
          select na ->> 'id' as id, na as elem
            from jsonb_array_elements(new.data -> 'announcements') na
        )
        select 1
          from old_a
          full outer join new_a on new_a.id = old_a.id
         where
           -- Deleted GVCN announcement
           (old_a.id is not null and old_a.elem ->> 'authorRole' = 'teacher' and new_a.id is null)
           -- Modified core fields of an existing GVCN announcement
           or (
             old_a.id is not null
             and new_a.id is not null
             and old_a.elem ->> 'authorRole' = 'teacher'
             and (
               coalesce(new_a.elem ->> 'authorRole', '') <> 'teacher'
               or coalesce(new_a.elem ->> 'title', '') is distinct from coalesce(old_a.elem ->> 'title', '')
               or coalesce(new_a.elem ->> 'content', '') is distinct from coalesce(old_a.elem ->> 'content', '')
               or coalesce(new_a.elem ->> 'tag', '') is distinct from coalesce(old_a.elem ->> 'tag', '')
               or coalesce(new_a.elem -> 'eventDate', 'null'::jsonb) is distinct from coalesce(old_a.elem -> 'eventDate', 'null'::jsonb)
               or coalesce(new_a.elem -> 'pinned', 'false'::jsonb) is distinct from coalesce(old_a.elem -> 'pinned', 'false'::jsonb)
               or coalesce(new_a.elem ->> 'author', '') is distinct from coalesce(old_a.elem ->> 'author', '')
               or coalesce(new_a.elem ->> 'visibility', 'public') is distinct from coalesce(old_a.elem ->> 'visibility', 'public')
               or coalesce(new_a.elem -> 'visibleToStudentIds', '[]'::jsonb) is distinct from coalesce(old_a.elem -> 'visibleToStudentIds', '[]'::jsonb)
               or coalesce(new_a.elem -> 'attachments', '[]'::jsonb) is distinct from coalesce(old_a.elem -> 'attachments', '[]'::jsonb)
               or coalesce(new_a.elem ->> 'createdAt', '') is distinct from coalesce(old_a.elem ->> 'createdAt', '')
             )
           )
           -- Forged new or promoted `authorRole = 'teacher'` announcement by a non-teacher
           or (
             new_a.id is not null
             and new_a.elem ->> 'authorRole' = 'teacher'
             and (old_a.id is null or coalesce(old_a.elem ->> 'authorRole', '') <> 'teacher')
           )
      ) then
        raise exception 'Không được phép xoá, sửa nội dung hoặc giả mạo thông báo của Giáo viên chủ nhiệm (Fortress Guard).';
      end if;
    end if;
  end if;

  -- 4. Non-officer (regular student) guards
  if not is_officer then
    -- 4a. O(1) lock on officer/teacher-managed slices
    if coalesce(new.data -> 'attendance', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'attendance', '{}'::jsonb) then
      raise exception 'Chỉ GVCN hoặc Ban cán sự mới được cập nhật điểm danh (Fortress Guard).';
    end if;

    if coalesce(new.data -> 'tasks', '[]'::jsonb)
         is distinct from coalesce(old.data -> 'tasks', '[]'::jsonb)
       or coalesce(new.data -> 'schedule', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'schedule', '{}'::jsonb)
       or coalesce(new.data -> 'seating', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'seating', '{}'::jsonb)
       or coalesce(new.data -> 'dutyLogs', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'dutyLogs', '{}'::jsonb)
    then
      raise exception 'Chỉ GVCN hoặc Ban cán sự mới được chỉnh sửa nhiệm vụ, lịch học, sơ đồ chỗ ngồi hoặc trực nhật (Fortress Guard).';
    end if;

    -- 4b. `kudos[]` guard (O(1) short-circuit + O(N) hash join):
    --     Students cannot edit existing kudos content and cannot delete classmates' kudos,
    --     but MAY delete their own sent/received kudos (`authorStudentId` or `toStudentId = my_sid`)
    --     and retain the 60-item FIFO cap when appending new kudos.
    if coalesce(new.data -> 'kudos', '[]'::jsonb)
         is distinct from coalesce(old.data -> 'kudos', '[]'::jsonb)
       and jsonb_typeof(old.data -> 'kudos') = 'array' then
      if jsonb_typeof(new.data -> 'kudos') <> 'array' then
        raise exception 'Không được phép xoá hoặc sửa nội dung lời khen (Kudos) (Fortress Guard).';
      end if;

      if exists (
        with old_k as (
          select ok ->> 'id' as id, ok as elem
            from jsonb_array_elements(old.data -> 'kudos') ok
        ),
        new_k as (
          select nk ->> 'id' as id, nk as elem
            from jsonb_array_elements(new.data -> 'kudos') nk
        )
        select 1
          from old_k
          join new_k on new_k.id = old_k.id
         where coalesce(new_k.elem ->> 'message', '') is distinct from coalesce(old_k.elem ->> 'message', '')
            or coalesce(new_k.elem ->> 'toStudentId', '') is distinct from coalesce(old_k.elem ->> 'toStudentId', '')
            or coalesce(new_k.elem ->> 'fromName', '') is distinct from coalesce(old_k.elem ->> 'fromName', '')
            or coalesce(new_k.elem ->> 'authorStudentId', '') is distinct from coalesce(old_k.elem ->> 'authorStudentId', '')
      ) then
        raise exception 'Không được phép chỉnh sửa nội dung lời khen (Kudos) đã gửi (Fortress Guard).';
      end if;

      if exists (
        with old_k as (
          select ok ->> 'id' as id, ok as elem
            from jsonb_array_elements(old.data -> 'kudos') ok
        ),
        new_k as (
          select nk ->> 'id' as id
            from jsonb_array_elements(new.data -> 'kudos') nk
        )
        select 1
          from old_k
          left join new_k on new_k.id = old_k.id
         where new_k.id is null
           -- Own sent or received kudos may be removed by the student
           and not (
             my_sid is not null
             and (
               coalesce(old_k.elem ->> 'authorStudentId', '') = my_sid
               or coalesce(old_k.elem ->> 'toStudentId', '') = my_sid
             )
           )
           -- FIFO 60-item tail trim is permitted only when >= 60 kudos remain
           and jsonb_array_length(new.data -> 'kudos') < 60
      ) then
        raise exception 'Không được phép xoá lời khen (Kudos) của thành viên khác (Fortress Guard).';
      end if;
    end if;

    -- 4c. `deletedItemIds` guard (O(1) short-circuit + O(N) monotonic & provenance check):
    --     Regular students may ONLY append tombstones (never delete/backdate existing keys)
    --     for IDs genuinely removed in THIS update from non-GVCN `announcements`,
    --     `announcements[].replies[]`, `resources`, or own `kudos` (NEVER `entries`, `tasks`,
    --     `polls`, `fundTransactions`, or GVCN `announcements`).
    if coalesce(new.data -> 'deletedItemIds', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'deletedItemIds', '{}'::jsonb) then
      if jsonb_typeof(coalesce(new.data -> 'deletedItemIds', '{}'::jsonb)) <> 'object' then
        raise exception 'Dữ liệu nhật ký xoá mục không hợp lệ (Fortress Guard).';
      end if;

      if exists (
        with old_d as (
          select key as id, value as val
            from jsonb_each_text(coalesce(old.data -> 'deletedItemIds', '{}'::jsonb))
        ),
        new_d as (
          select key as id, value as val
            from jsonb_each_text(coalesce(new.data -> 'deletedItemIds', '{}'::jsonb))
        ),
        -- Items removed in this exact UPDATE from student-deletable collections
        removed_ann as (
          select oa ->> 'id' as id
            from jsonb_array_elements(coalesce(old.data -> 'announcements', '[]'::jsonb)) oa
            left join jsonb_array_elements(coalesce(new.data -> 'announcements', '[]'::jsonb)) na
              on na ->> 'id' = oa ->> 'id'
           where na is null
             and coalesce(oa ->> 'authorRole', '') <> 'teacher'
             and (
               nullif(btrim(coalesce(oa ->> 'authorStudentId', '')), '') is null
               or (my_sid is not null and oa ->> 'authorStudentId' = my_sid)
             )
        ),
        removed_replies as (
          select old_r.id
            from (
              select rep ->> 'id' as id
                from jsonb_array_elements(coalesce(old.data -> 'announcements', '[]'::jsonb)) oa,
                     jsonb_array_elements(
                       case when jsonb_typeof(oa -> 'replies') = 'array' then oa -> 'replies' else '[]'::jsonb end
                     ) rep
               where coalesce(rep ->> 'authorRole', '') <> 'teacher'
            ) old_r
            left join (
              select rep ->> 'id' as id
                from jsonb_array_elements(coalesce(new.data -> 'announcements', '[]'::jsonb)) na,
                     jsonb_array_elements(
                       case when jsonb_typeof(na -> 'replies') = 'array' then na -> 'replies' else '[]'::jsonb end
                     ) rep
            ) new_r on new_r.id = old_r.id
           where new_r.id is null
        ),
        removed_resources as (
          select or_item ->> 'id' as id
            from jsonb_array_elements(coalesce(old.data -> 'resources', '[]'::jsonb)) or_item
            left join jsonb_array_elements(coalesce(new.data -> 'resources', '[]'::jsonb)) nr_item
              on nr_item ->> 'id' = or_item ->> 'id'
           where nr_item is null
             and my_sid is not null
             and coalesce(or_item ->> 'ownerStudentId', '') = my_sid
        ),
        removed_own_kudos as (
          select ok ->> 'id' as id
            from jsonb_array_elements(coalesce(old.data -> 'kudos', '[]'::jsonb)) ok
            left join jsonb_array_elements(coalesce(new.data -> 'kudos', '[]'::jsonb)) nk
              on nk ->> 'id' = ok ->> 'id'
           where nk is null
             and my_sid is not null
             and (
               coalesce(ok ->> 'authorStudentId', '') = my_sid
               or coalesce(ok ->> 'toStudentId', '') = my_sid
             )
        ),
        allowed_new_ids as (
          select id from removed_ann
          union
          select id from removed_replies
          union
          select id from removed_resources
          union
          select id from removed_own_kudos
        ),
        protected_ids as (
          select e ->> 'id' as id from jsonb_array_elements(coalesce(old.data -> 'entries', '[]'::jsonb)) e
          union
          select t ->> 'id' as id from jsonb_array_elements(coalesce(old.data -> 'tasks', '[]'::jsonb)) t
          union
          select p ->> 'id' as id from jsonb_array_elements(coalesce(old.data -> 'polls', '[]'::jsonb)) p
          union
          select f ->> 'id' as id from jsonb_array_elements(coalesce(old.data -> 'fundTransactions', '[]'::jsonb)) f
          union
          select a ->> 'id' as id
            from jsonb_array_elements(coalesce(old.data -> 'announcements', '[]'::jsonb)) a
           where a ->> 'authorRole' = 'teacher'
        )
        select 1
          from old_d
          full outer join new_d on new_d.id = old_d.id
         where
           -- Cannot remove or backdate existing tombstones
           (old_d.id is not null and (new_d.id is null or new_d.val < old_d.val))
           -- Any newly added tombstone must match a genuinely removed student-deletable item
           -- and must NEVER target protected collections
           or (
             old_d.id is null
             and new_d.id is not null
             and (
               exists (select 1 from protected_ids pi where pi.id = new_d.id)
               or not exists (select 1 from allowed_new_ids ai where ai.id = new_d.id)
             )
           )
      ) then
        raise exception 'Phát hiện thao tác trái phép với nhật ký xoá mục (deletedItemIds) (Fortress Guard).';
      end if;
    end if;

    -- 4d. `deletedDriveFileIds` guard (O(1) short-circuit + O(N) monotonic & ownership check):
    --     Regular students may ONLY append Drive tombstones (never delete/backdate existing keys)
    --     for Drive IDs owned by `auth.uid()` in `private.drive_file_owners`, recently deleted by
    --     `auth.uid()` via `drive-proxy` (`private.security_audit_logs`), or stripped in this
    --     update from a non-GVCN announcement attachment / removed resource.
    if coalesce(new.data -> 'deletedDriveFileIds', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'deletedDriveFileIds', '{}'::jsonb) then
      if jsonb_typeof(coalesce(new.data -> 'deletedDriveFileIds', '{}'::jsonb)) <> 'object' then
        raise exception 'Dữ liệu nhật ký xoá tệp Drive không hợp lệ (Fortress Guard).';
      end if;

      if exists (
        with old_df as (
          select key as fid, value as val
            from jsonb_each_text(coalesce(old.data -> 'deletedDriveFileIds', '{}'::jsonb))
        ),
        new_df as (
          select key as fid, value as val
            from jsonb_each_text(coalesce(new.data -> 'deletedDriveFileIds', '{}'::jsonb))
        ),
        old_non_gvcn_att as (
          select att
            from jsonb_array_elements(coalesce(old.data -> 'announcements', '[]'::jsonb)) oa,
                 jsonb_array_elements(
                   case when jsonb_typeof(oa -> 'attachments') = 'array' then oa -> 'attachments' else '[]'::jsonb end
                 ) att
           where coalesce(oa ->> 'authorRole', '') <> 'teacher'
        ),
        new_non_gvcn_att as (
          select att
            from jsonb_array_elements(coalesce(new.data -> 'announcements', '[]'::jsonb)) na,
                 jsonb_array_elements(
                   case when jsonb_typeof(na -> 'attachments') = 'array' then na -> 'attachments' else '[]'::jsonb end
                 ) att
           where coalesce(na ->> 'authorRole', '') <> 'teacher'
        ),
        removed_res_urls as (
          select coalesce(or_item ->> 'url', '') as url
            from jsonb_array_elements(coalesce(old.data -> 'resources', '[]'::jsonb)) or_item
            left join jsonb_array_elements(coalesce(new.data -> 'resources', '[]'::jsonb)) nr_item
              on nr_item ->> 'id' = or_item ->> 'id'
           where nr_item is null
             and my_sid is not null
             and coalesce(or_item ->> 'ownerStudentId', '') = my_sid
        )
        select 1
          from old_df
          full outer join new_df on new_df.fid = old_df.fid
         where
           -- Cannot remove or backdate existing Drive tombstones
           (old_df.fid is not null and (new_df.fid is null or new_df.val < old_df.val))
           -- Any newly added Drive tombstone must be a valid Drive ID and prove ownership
           -- or same-update non-GVCN removal (literal `position()` avoids LIKE wildcard bypasses)
           or (
             old_df.fid is null
             and new_df.fid is not null
             and (
               new_df.fid !~ '^[A-Za-z0-9_-]{15,120}$'
               -- Must NEVER target a file currently owned by another member
               or (
                 to_regclass('private.drive_file_owners') is not null
                 and exists (
                   select 1
                     from private.drive_file_owners o
                    where o.drive_file_id = new_df.fid
                      and o.uploader_uid is not null
                      and o.uploader_uid <> auth.uid()
                 )
               )
               or not (
                 -- Proof 1: Owned by caller in `private.drive_file_owners`
                 (
                   to_regclass('private.drive_file_owners') is not null
                   and exists (
                     select 1
                       from private.drive_file_owners o
                      where o.drive_file_id = new_df.fid
                        and o.uploader_uid = auth.uid()
                   )
                 )
                 -- Proof 2: Just deleted by caller through `drive-proxy`
                 or (
                   to_regclass('private.security_audit_logs') is not null
                   and exists (
                     select 1
                       from private.security_audit_logs l
                      where l.event_type = 'drive_file_deleted'
                        and l.user_id = auth.uid()
                        and l.detail ->> 'driveFileId' = new_df.fid
                        and l.created_at >= now() - interval '15 minutes'
                   )
                 )
                 -- Proof 3: Stripped from a non-GVCN announcement attachment in this update
                 or (
                   exists (
                     select 1
                       from old_non_gvcn_att oa_att
                      where oa_att.att ->> 'id' = new_df.fid
                         or oa_att.att ->> 'driveFileId' = new_df.fid
                         or position(new_df.fid in coalesce(oa_att.att ->> 'url', '')) > 0
                   )
                   and not exists (
                     select 1
                       from new_non_gvcn_att na_att
                      where na_att.att ->> 'id' = new_df.fid
                         or na_att.att ->> 'driveFileId' = new_df.fid
                         or position(new_df.fid in coalesce(na_att.att ->> 'url', '')) > 0
                   )
                 )
                 -- Proof 4: Belonged to a student-owned resource removed in this update
                 or exists (
                   select 1
                     from removed_res_urls rru
                    where position(new_df.fid in rru.url) > 0
                 )
               )
             )
           )
      ) then
        raise exception 'Phát hiện thao tác trái phép với nhật ký xoá tệp Drive (deletedDriveFileIds) (Fortress Guard).';
      end if;
    end if;

    -- 4e. `polls[]` guard (O(1) short-circuit + O(N) hash join + strictly own vote only)
    if coalesce(new.data -> 'polls', '[]'::jsonb)
         is distinct from coalesce(old.data -> 'polls', '[]'::jsonb)
       and jsonb_typeof(old.data -> 'polls') = 'array' then
      allowed_vote_keys := case
        when my_sid is not null then array[auth.uid()::text, 'stu_' || my_sid, my_sid]
        else array[auth.uid()::text]
      end;

      if jsonb_typeof(new.data -> 'polls') <> 'array'
         or exists (
           with old_p as (
             select op ->> 'id' as id, op as elem
               from jsonb_array_elements(old.data -> 'polls') op
           ),
           new_p as (
             select np ->> 'id' as id, np as elem
               from jsonb_array_elements(new.data -> 'polls') np
           )
           select 1
             from old_p
             full outer join new_p on new_p.id = old_p.id
            where
              old_p.id is null
              or new_p.id is null
              or coalesce(new_p.elem ->> 'question', '') is distinct from coalesce(old_p.elem ->> 'question', '')
              or coalesce(new_p.elem -> 'options', '[]'::jsonb) is distinct from coalesce(old_p.elem -> 'options', '[]'::jsonb)
              or coalesce(new_p.elem -> 'closed', 'false'::jsonb) is distinct from coalesce(old_p.elem -> 'closed', 'false'::jsonb)
              or coalesce(new_p.elem ->> 'author', '') is distinct from coalesce(old_p.elem ->> 'author', '')
              or coalesce(new_p.elem ->> 'createdAt', '') is distinct from coalesce(old_p.elem ->> 'createdAt', '')
              or jsonb_typeof(coalesce(new_p.elem -> 'votes', '{}'::jsonb)) <> 'object'
              or (
                coalesce((old_p.elem ->> 'closed')::boolean, false) = true
                and coalesce(new_p.elem -> 'votes', '{}'::jsonb) is distinct from coalesce(old_p.elem -> 'votes', '{}'::jsonb)
              )
              or (
                (coalesce(new_p.elem -> 'votes', '{}'::jsonb) - allowed_vote_keys)
                is distinct from
                (coalesce(old_p.elem -> 'votes', '{}'::jsonb) - allowed_vote_keys)
              )
         ) then
        raise exception 'Học sinh chỉ được bình chọn cho chính mình trên cuộc bình chọn đang mở (Fortress Guard).';
      end if;
    end if;
  end if;

  -- 5. `entries[]` guard (O(1) short-circuit + O(N) hash join)
  if coalesce(new.data -> 'entries', '[]'::jsonb)
       is distinct from coalesce(old.data -> 'entries', '[]'::jsonb) then
    if jsonb_typeof(old.data -> 'entries') = 'array'
       and jsonb_typeof(new.data -> 'entries') <> 'array' then
      raise exception 'Phát hiện dữ liệu nhật ký điểm không hợp lệ (Fortress Guard).';
    end if;

    if jsonb_typeof(new.data -> 'entries') = 'array' then
      -- 5a. Block duplicate entry ID injection (prevents approved-entry cloning)
      if exists (
        with new_counts as (
          select ne ->> 'id' as id, count(*) as cnt
            from jsonb_array_elements(new.data -> 'entries') ne
           group by ne ->> 'id'
          having count(*) > 1
        ),
        old_counts as (
          select oe ->> 'id' as id, count(*) as cnt
            from jsonb_array_elements(coalesce(old.data -> 'entries', '[]'::jsonb)) oe
           group by oe ->> 'id'
        )
        select 1
          from new_counts nc
          left join old_counts oc on oc.id is not distinct from nc.id
         where nc.cnt > coalesce(oc.cnt, 0)
      ) then
        raise exception 'Phát hiện trùng lặp mã mục điểm trái phép (Fortress Guard).';
      end if;

      -- 5b. Delta check (O(N)): every NEW or MODIFIED entry must have strict numeric points in [-20, 20]
      if exists (
        with old_e as (
          select oe ->> 'id' as id, oe as elem
            from jsonb_array_elements(coalesce(old.data -> 'entries', '[]'::jsonb)) oe
        ),
        new_e as (
          select ne ->> 'id' as id, ne as elem
            from jsonb_array_elements(new.data -> 'entries') ne
        )
        select 1
          from new_e
          left join old_e on old_e.id = new_e.id
         where (old_e.id is null or old_e.elem is distinct from new_e.elem)
           and (
             jsonb_typeof(new_e.elem) <> 'object'
             or nullif(btrim(coalesce(new_e.elem ->> 'id', '')), '') is null
             or not (new_e.elem ? 'points')
             or jsonb_typeof(new_e.elem -> 'points') <> 'number'
             or abs((new_e.elem ->> 'points')::numeric) > 20
           )
      ) then
        raise exception 'Phát hiện dữ liệu điểm bất thường hoặc sai kiểu số (Fortress Guard).';
      end if;

      -- 5c. Approved-entry full core lock (O(N)) for ALL non-teachers (including officers)
      if jsonb_typeof(old.data -> 'entries') = 'array' then
        if exists (
          with old_e as (
            select oe ->> 'id' as id, oe as elem
              from jsonb_array_elements(old.data -> 'entries') oe
             where coalesce(oe ->> 'status', 'approved') = 'approved'
          ),
          new_e as (
            select ne ->> 'id' as id, ne as elem
              from jsonb_array_elements(new.data -> 'entries') ne
          )
          select 1
            from old_e
            left join new_e on new_e.id = old_e.id
           where new_e.id is null
              or new_e.elem -> 'points' is distinct from old_e.elem -> 'points'
              or coalesce(new_e.elem ->> 'studentId', '') <> coalesce(old_e.elem ->> 'studentId', '')
              or coalesce(new_e.elem ->> 'kind', '') <> coalesce(old_e.elem ->> 'kind', '')
              or coalesce(new_e.elem ->> 'status', 'approved') <> coalesce(old_e.elem ->> 'status', 'approved')
              or coalesce(new_e.elem ->> 'title', '') <> coalesce(old_e.elem ->> 'title', '')
              or coalesce(new_e.elem ->> 'description', '') <> coalesce(old_e.elem ->> 'description', '')
              or coalesce(new_e.elem ->> 'proofUrl', '') <> coalesce(old_e.elem ->> 'proofUrl', '')
              or coalesce(new_e.elem -> 'speechCount', 'null'::jsonb) is distinct from coalesce(old_e.elem -> 'speechCount', 'null'::jsonb)
              or coalesce(new_e.elem ->> 'subject', '') <> coalesce(old_e.elem ->> 'subject', '')
              or coalesce(new_e.elem ->> 'date', '') <> coalesce(old_e.elem ->> 'date', '')
              or coalesce(new_e.elem ->> 'category', '') <> coalesce(old_e.elem ->> 'category', '')
              or coalesce(new_e.elem ->> 'level', '') <> coalesce(old_e.elem ->> 'level', '')
        ) then
          raise exception 'Chỉ Giáo viên chủ nhiệm mới được chỉnh sửa hoặc xoá mục điểm đã duyệt (Fortress Guard).';
        end if;
      end if;

      -- 5d. Additional regular-student restrictions (O(N) hash join)
      if not is_officer and jsonb_typeof(old.data -> 'entries') = 'array' then
        if exists (
          with old_e as (
            select oe ->> 'id' as id, oe as elem
              from jsonb_array_elements(old.data -> 'entries') oe
          ),
          new_e as (
            select ne ->> 'id' as id, ne as elem
              from jsonb_array_elements(new.data -> 'entries') ne
          )
          select 1
            from old_e
            left join new_e on new_e.id = old_e.id
           where new_e.id is null
              or new_e.elem is distinct from old_e.elem
        ) then
          raise exception 'Học sinh không được chỉnh sửa hoặc xoá mục điểm có sẵn (Fortress Guard).';
        end if;

        if exists (
          with old_e as (
            select oe ->> 'id' as id
              from jsonb_array_elements(old.data -> 'entries') oe
          ),
          new_e as (
            select ne ->> 'id' as id, ne as elem
              from jsonb_array_elements(new.data -> 'entries') ne
          )
          select 1
            from new_e
            left join old_e on old_e.id = new_e.id
           where old_e.id is null
             and (
               coalesce(new_e.elem ->> 'status', 'approved') <> 'pending'
               or my_sid is null
               or coalesce(new_e.elem ->> 'studentId', '') <> my_sid
             )
        ) then
          raise exception 'Học sinh chỉ được gửi mục điểm chờ duyệt (pending) cho chính mình (Fortress Guard).';
        end if;
      end if;
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_class_state_mutation on public.class_state;
create trigger trg_guard_class_state_mutation
  before update on public.class_state
  for each row execute function public.guard_class_state_mutation();

-- One-time cleanup of existing `class10t4` row: strip `role`, `currentStudentId`,
-- `feedback`, and student PII (`phone`/`email`/`address`/`note`) immediately.
update public.class_state
   set data = case
     when jsonb_typeof(data -> 'students') = 'array' then
       jsonb_set(
         data - 'role' - 'currentStudentId' - 'feedback',
         '{students}',
         coalesce((
           select jsonb_agg(s - 'phone' - 'email' - 'address' - 'note' order by ord)
             from jsonb_array_elements(data -> 'students') with ordinality as t(s, ord)
         ), '[]'::jsonb)
       )
     else
       data - 'role' - 'currentStudentId' - 'feedback'
   end
 where id = 'class10t4'
   and jsonb_typeof(data) = 'object';

-- -----------------------------------------------------------------------------
-- 6) [M2] GVCN-Only Member Management RPC (`public.app_admin_update_member`)
-- -----------------------------------------------------------------------------
create or replace function public.app_admin_update_member(
  target uuid,
  new_role text default null,
  new_status text default null,
  new_student_id text default null,
  clear_student boolean default false,
  new_can_view_private boolean default null
) returns void
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ giáo viên chủ nhiệm mới được quản lý thành viên.';
  end if;

  if target is null then
    raise exception 'Thiếu mã thành viên cần cập nhật.';
  end if;

  if target = auth.uid()
     and (
       (new_role is not null and new_role <> 'teacher')
       or (new_status is not null and new_status <> 'approved')
     ) then
    raise exception 'Bạn không thể tự hạ quyền hoặc tự chặn chính mình.';
  end if;

  if new_role is not null and new_role not in ('teacher', 'subject_teacher', 'editor', 'student') then
    raise exception 'Vai trò không hợp lệ.';
  end if;

  if new_status is not null and new_status not in ('pending', 'approved', 'rejected', 'blocked') then
    raise exception 'Trạng thái không hợp lệ.';
  end if;

  update public.profiles
     set role = coalesce(new_role, role),
         status = coalesce(new_status, status),
         student_id = case
           when coalesce(clear_student, false) then null
           else coalesce(new_student_id, student_id)
         end,
         can_view_private = coalesce(new_can_view_private, can_view_private),
         updated_at = now()
   where id = target;

  if to_regclass('private.security_audit_logs') is not null then
    insert into private.security_audit_logs (severity, event_type, endpoint, user_id, detail)
    values (
      'info',
      'member_profile_updated_by_teacher',
      'rpc:app_admin_update_member',
      auth.uid(),
      jsonb_build_object(
        'target', target,
        'newRole', new_role,
        'newStatus', new_status,
        'clearStudent', coalesce(clear_student, false),
        'newCanViewPrivate', new_can_view_private
      )
    );
  end if;
end $$;

revoke all on function public.app_admin_update_member(uuid, text, text, text, boolean, boolean)
  from public, anon;
grant execute on function public.app_admin_update_member(uuid, text, text, text, boolean, boolean)
  to authenticated;

-- -----------------------------------------------------------------------------
-- 7) [M5 + Drive #3] `public.class_photos` Role Derivation, URL Tightening,
--    Realtime Publication, REPLICA IDENTITY FULL, and Index Optimization
-- -----------------------------------------------------------------------------
create or replace function public.guard_class_photos_owner()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_fid text := btrim(coalesce(new.drive_file_id, ''));
  existing_owner uuid;
  derived_role text;
begin
  -- `service_role` & direct DB migrations bypass
  if auth.role() = 'service_role'
     or (auth.uid() is null and coalesce(auth.role(), '') not in ('anon', 'authenticated')) then
    return new;
  end if;

  -- Strictly derive `uploader_role` from `public.profiles.role` (never trust client spoofing)
  select p.role
    into derived_role
    from public.profiles p
   where p.id = auth.uid()
     and p.status = 'approved'
   limit 1;

  new.uploader_role := case
    when derived_role in ('teacher', 'subject_teacher', 'editor', 'student') then derived_role
    else 'student'
  end;

  if public.app_is_teacher() then
    return new;
  end if;

  if clean_fid <> '' and to_regclass('private.drive_file_owners') is not null then
    select o.uploader_uid
      into existing_owner
      from private.drive_file_owners o
     where o.drive_file_id = clean_fid
     limit 1;

    if existing_owner is not null and existing_owner <> auth.uid() then
      raise exception 'Mã tệp Google Drive này đã thuộc quyền sở hữu của thành viên khác.';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_class_photos_owner on public.class_photos;
create trigger trg_guard_class_photos_owner
  before insert on public.class_photos
  for each row execute function public.guard_class_photos_owner();

-- Tighten `class_photos` INSERT policy to Google Drive / Docs / googleusercontent HTTPS domains only
drop policy if exists "class_photos member insert" on public.class_photos;
create policy "class_photos member insert" on public.class_photos
  for insert to authenticated
  with check (
    public.app_is_member()
    and uploader_uid = auth.uid()
    and image_url ~* '^https://(lh3\.googleusercontent\.com/|drive\.google\.com/|docs\.google\.com/|[a-z0-9-]+\.googleusercontent\.com/)'
    and (
      drive_url is null
      or drive_url = ''
      or drive_url ~* '^https://(drive\.google\.com/|docs\.google\.com/|lh3\.googleusercontent\.com/)'
    )
  );

-- Enable `REPLICA IDENTITY FULL` on `public.class_photos` so DELETE Realtime events include old row
alter table public.class_photos replica identity full;

-- Add `public.class_photos` and `public.class_state` to `supabase_realtime` idempotently
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
        from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'class_photos'
    ) then
      execute 'alter publication supabase_realtime add table public.class_photos';
    end if;

    if not exists (
      select 1
        from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'class_state'
    ) then
      execute 'alter publication supabase_realtime add table public.class_state';
    end if;
  end if;
end $$;

-- Optimize gallery pagination index & drop redundant non-unique `drive_file_id` index
create index if not exists class_photos_created_at_id_desc_idx
  on public.class_photos (created_at desc, id desc);

drop index if exists public.class_photos_drive_file_id_idx;

-- -----------------------------------------------------------------------------
-- 8) [L1] Revoke `EXECUTE` on all trigger functions & enable RLS on `private.*`
-- -----------------------------------------------------------------------------
do $$
declare
  fn record;
  tbl record;
begin
  for fn in
    select n.nspname as schema_name,
           p.proname as func_name,
           pg_get_function_identity_arguments(p.oid) as func_args
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and pg_get_function_result(p.oid) = 'trigger'
  loop
    execute format(
      'revoke all on function %I.%I(%s) from public, anon, authenticated',
      fn.schema_name,
      fn.func_name,
      fn.func_args
    );
  end loop;

  for tbl in
    select c.relname as table_name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'private'
       and c.relkind = 'r'
  loop
    execute format('alter table private.%I enable row level security', tbl.table_name);
    execute format('revoke all on table private.%I from public, anon, authenticated', tbl.table_name);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
