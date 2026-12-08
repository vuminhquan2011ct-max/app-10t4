-- =============================================================================
--  Class 10T4 — Foundational Security Hardening Migration (Complete)
--  File: supabase/migrations/20261208_foundation_security_hardening.sql
--
--  Closes all 6 audited database-kernel gaps (100% idempotent):
--    1. [CRITICAL] Removes legacy `schema.sql` self-approval traps:
--       - Drops `public.app_ensure_profile()` (which turned `pending` -> `approved`)
--       - Drops `app_on_auth_user_created` trigger & `public.app_handle_new_user()`
--         (alphabetically ran before `on_auth_user_created_profile` and inserted `approved`)
--       - Sets `public.profiles.status` default to `'pending'` and makes
--         `handle_new_auth_user_profile()` the SOLE auth insert trigger (existing
--         approved accounts remain completely untouched).
--    2. [HIGH] Duplicate `drive_file_id` IDOR & photo moderation hardening:
--       - Deduplicates any existing duplicate `drive_file_id` rows
--       - Adds partial `UNIQUE` index `class_photos_drive_file_id_uniq`
--       - Adds `BEFORE INSERT` trigger `trg_guard_class_photos_owner` blocking
--         non-teachers from claiming another member's `drive_file_id`
--       - Restricts `class_photos` DELETE to GVCN (`app_is_teacher()`),
--         explicit GVCN-appointed `editor` (`app_can_edit()`), or photo uploader
--         (`uploader_uid = auth.uid()`), preventing regular officers from
--         mass-deleting classmates' photos.
--    3. [HIGH + AVAILABILITY] Delta-only strict `guard_class_state_mutation()`:
--       - Validates ONLY new/modified `entries` against `old.data -> 'entries'`
--         so historical GVCN entries (>50 pts) NEVER break student sync!
--       - Rejects non-numeric `points` (string `"99999"`, null, bool, object) and
--         enforces `abs(points) <= 20` for non-teacher new entries.
--       - Locks already-approved entries against edits/deletes by ANY non-teacher
--         (including Ban cán sự officers!).
--       - Restricts regular students to submitting `pending` entries for their
--         own `studentId`, and blocks modifying `attendance` or deleting `kudos`/`polls`.
--    4. [MEDIUM] Hardens `public.app_is_teacher()`:
--       - Checks `private.security_bans` for active `user:<auth.uid()>` bans
--       - Supports optional `private.security_system_state.require_teacher_mfa`
--         (`aal2` JWT claim check, default `false` for zero self-lockout).
--    5. [MEDIUM] Privileged Realtime Broadcast isolation (`realtime.messages`):
--       - Dedicated topic `'class10t4-admin-v1'`: members `SELECT`, ONLY GVCN `INSERT`.
--    6. [MEDIUM + LOW] Data recovery & log retention:
--       - Adds `private.class_state_history` throttled snapshots (5m interval, max 50)
--         + GVCN-only `app_class_state_history()` & `app_restore_class_state(id)` RPCs
--       - Adds `private.prune_old_security_records()` auto-pruning 90d audit logs
--         and 30d expired non-permanent bans.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) [CRITICAL] Remove legacy `schema.sql` self-approval backdoors & default
--    new self-signups to `status = 'pending'` (existing approved rows untouched)
-- -----------------------------------------------------------------------------
drop trigger if exists app_on_auth_user_created on auth.users;
drop function if exists public.app_handle_new_user();
drop function if exists public.app_ensure_profile();

alter table public.profiles
  alter column status set default 'pending';

create or replace function public.handle_new_auth_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  assigned_role text;
  assigned_status text;
begin
  assigned_role := case
    when (new.raw_app_meta_data ->> 'role') in ('teacher', 'subject_teacher', 'editor', 'student')
    then (new.raw_app_meta_data ->> 'role')
    else 'student'
  end;

  -- Only server-verified teacher invites (`teacher` / `subject_teacher`) or
  -- pre-registered accounts minted by `auth-gateway` (`preapproved = 'true'`)
  -- are auto-approved; all other self-signups wait in `pending` for GVCN review.
  assigned_status := case
    when assigned_role in ('teacher', 'subject_teacher')
      or coalesce(new.raw_app_meta_data ->> 'preapproved', '') = 'true'
    then 'approved'
    else 'pending'
  end;

  insert into public.profiles (id, email, display_name, role, status, student_id, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(new.email, ''), '@', 1),
      ''
    ),
    assigned_role,
    assigned_status,
    case
      when assigned_role = 'student'
      then nullif(trim(coalesce(new.raw_app_meta_data ->> 'account_id', '')), '')
      else null
    end,
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;

  return new;
end $$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_auth_user_profile();

-- -----------------------------------------------------------------------------
-- 2) Harden `public.app_is_teacher()` against active user bans + optional MFA
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('private.security_system_state') is not null then
    alter table private.security_system_state
      add column if not exists require_teacher_mfa boolean not null default false;
  end if;
end $$;

create or replace function public.app_is_teacher() returns boolean
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  uid uuid := auth.uid();
  is_t boolean := false;
  mfa_required boolean := false;
begin
  if uid is null then
    return false;
  end if;

  select exists (
    select 1
      from public.profiles p
     where p.id = uid
       and p.status = 'approved'
       and p.role = 'teacher'
  ) into is_t;

  if not is_t then
    return false;
  end if;

  -- Fail closed if the teacher account itself is actively banned in `private.security_bans`
  if to_regclass('private.security_bans') is not null then
    if exists (
      select 1
        from private.security_bans b
       where b.ban_key = 'user:' || uid::text
         and (
           b.permanent = true
           or (b.banned_until is not null and b.banned_until > now())
         )
    ) then
      return false;
    end if;
  end if;

  -- Optional MFA (`aal2`) enforcement when GVCN turns on `require_teacher_mfa`
  if to_regclass('private.security_system_state') is not null then
    select coalesce(s.require_teacher_mfa, false)
      into mfa_required
      from private.security_system_state s
     where s.id = 'global';

    if mfa_required and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then
      return false;
    end if;
  end if;

  return true;
end $$;

revoke all on function public.app_is_teacher() from public, anon;
grant execute on function public.app_is_teacher() to authenticated;

-- -----------------------------------------------------------------------------
-- 3) Prevent duplicate `drive_file_id` IDOR hijack & tighten `class_photos` DELETE
-- -----------------------------------------------------------------------------
delete from public.class_photos cp
using (
  select ctid
    from (
      select
        ctid,
        row_number() over (
          partition by drive_file_id
          order by created_at asc nulls last, id asc
        ) as rn
      from public.class_photos
      where drive_file_id is not null
        and btrim(drive_file_id) <> ''
    ) ranked
   where ranked.rn > 1
) dupes
where cp.ctid = dupes.ctid;

create unique index if not exists class_photos_drive_file_id_uniq
  on public.class_photos (drive_file_id)
  where drive_file_id is not null and btrim(drive_file_id) <> '';

create or replace function public.guard_class_photos_owner()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_fid text := btrim(coalesce(new.drive_file_id, ''));
  existing_owner uuid;
begin
  if auth.role() = 'service_role' or public.app_is_teacher() then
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

-- Tighten `class_photos` DELETE: GVCN (`app_is_teacher()`), explicit GVCN-granted
-- `editor` (`app_can_edit()`), or the uploader (`uploader_uid = auth.uid()`).
-- Regular student officers cannot mass-delete classmates' photos.
drop policy if exists "class_photos public read" on public.class_photos;
drop policy if exists "class_photos public insert" on public.class_photos;
drop policy if exists "class_photos public delete" on public.class_photos;
drop policy if exists "class_photos owner or teacher delete" on public.class_photos;
drop policy if exists "class_photos member or officer delete" on public.class_photos;

create policy "class_photos owner or teacher delete" on public.class_photos
  for delete to authenticated
  using (
    public.app_is_teacher()
    or (public.app_is_member() and public.app_can_edit())
    or (public.app_is_member() and uploader_uid = auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 4) Delta-only strict `guard_class_state_mutation()` (fixes string points,
--    availability on legacy >50 GVCN entries, officer approved-entry tamper,
--    and regular student attendance/kudos/polls/other-student pending tamper)
-- -----------------------------------------------------------------------------
create or replace function public.guard_class_state_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  is_officer boolean := false;
  my_sid text := null;
begin
  -- `service_role` (Edge Functions / migrations) & verified GVCN bypass
  if auth.role() = 'service_role' or public.app_is_teacher() then
    return new;
  end if;

  -- Legacy credentials blob is strictly locked to GVCN/service_role
  if new.id = 'class10t4_accounts_v1' then
    raise exception 'Không có quyền sửa bảng tài khoản lớp.';
  end if;

  if new.id <> 'class10t4' then
    return new;
  end if;

  -- Block non-teachers from modifying sensitive class-admin & financial keys
  if coalesce(new.data -> 'classInfo', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'classInfo', 'null'::jsonb)
     or coalesce(new.data -> 'accountsResetAt', 'null'::jsonb)
       is distinct from coalesce(old.data -> 'accountsResetAt', 'null'::jsonb)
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
  then
    raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
  end if;

  -- Block deleting any existing student OR altering officer positions/permissions
  if jsonb_typeof(old.data -> 'students') = 'array' then
    if jsonb_typeof(new.data -> 'students') <> 'array' then
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
    end if;

    if exists (
      select 1
        from jsonb_array_elements(old.data -> 'students') os
       where not exists (
         select 1
           from jsonb_array_elements(new.data -> 'students') ns
          where ns ->> 'id' = os ->> 'id'
       )
    ) then
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
    end if;

    if exists (
      select 1
        from jsonb_array_elements(old.data -> 'students') os
        join jsonb_array_elements(new.data -> 'students') ns
          on ns ->> 'id' = os ->> 'id'
       where coalesce(ns -> 'position', 'null'::jsonb)
               is distinct from coalesce(os -> 'position', 'null'::jsonb)
          or coalesce(ns -> 'positions', '[]'::jsonb)
               is distinct from coalesce(os -> 'positions', '[]'::jsonb)
          or coalesce(ns -> 'customPermissions', '[]'::jsonb)
               is distinct from coalesce(os -> 'customPermissions', '[]'::jsonb)
    ) then
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
    end if;

    if exists (
      select 1
        from jsonb_array_elements(new.data -> 'students') ns
       where not exists (
         select 1
           from jsonb_array_elements(old.data -> 'students') os
          where os ->> 'id' = ns ->> 'id'
       )
         and (
           nullif(trim(coalesce(ns ->> 'position', '')), '') is not null
           or (
             jsonb_typeof(ns -> 'positions') = 'array'
             and jsonb_array_length(ns -> 'positions') > 0
           )
           or (
             jsonb_typeof(ns -> 'customPermissions') = 'array'
             and jsonb_array_length(ns -> 'customPermissions') > 0
           )
         )
    ) then
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Fortress Guard).';
    end if;
  end if;

  -- Block non-teachers from deleting GVCN-authored announcements
  if jsonb_typeof(old.data -> 'announcements') = 'array'
     and jsonb_typeof(new.data -> 'announcements') = 'array' then
    if exists (
      select 1
        from jsonb_array_elements(old.data -> 'announcements') oa
       where oa ->> 'authorRole' = 'teacher'
         and not exists (
           select 1
             from jsonb_array_elements(new.data -> 'announcements') na
            where na ->> 'id' = oa ->> 'id'
         )
    ) then
      raise exception 'Không được phép xoá thông báo của Giáo viên chủ nhiệm (Fortress Guard).';
    end if;
  end if;

  is_officer := public.app_is_class_officer();

  -- Regular students cannot tamper with `attendance`, alter/delete `kudos`, or create/edit/delete `polls`
  if not is_officer then
    if coalesce(new.data -> 'attendance', '{}'::jsonb)
         is distinct from coalesce(old.data -> 'attendance', '{}'::jsonb) then
      raise exception 'Chỉ GVCN hoặc Ban cán sự mới được cập nhật điểm danh (Fortress Guard).';
    end if;

    if jsonb_typeof(old.data -> 'kudos') = 'array' then
      if jsonb_typeof(new.data -> 'kudos') <> 'array' then
        raise exception 'Không được phép xoá hoặc sửa nội dung lời khen (Kudos) (Fortress Guard).';
      end if;

      -- Block editing core content of any existing kudos (students may only increment `claps`)
      if exists (
        select 1
          from jsonb_array_elements(old.data -> 'kudos') ok
          join jsonb_array_elements(new.data -> 'kudos') nk
            on nk ->> 'id' = ok ->> 'id'
         where coalesce(nk ->> 'message', '') is distinct from coalesce(ok ->> 'message', '')
            or coalesce(nk ->> 'toStudentId', '') is distinct from coalesce(ok ->> 'toStudentId', '')
            or coalesce(nk ->> 'fromName', '') is distinct from coalesce(ok ->> 'fromName', '')
            or coalesce(nk ->> 'authorStudentId', '') is distinct from coalesce(ok ->> 'authorStudentId', '')
      ) then
        raise exception 'Không được phép chỉnh sửa nội dung lời khen (Kudos) đã gửi (Fortress Guard).';
      end if;

      -- Block deleting existing kudos (while permitting the 60-item FIFO cap when adding new kudos)
      if jsonb_array_length(new.data -> 'kudos') < least(jsonb_array_length(old.data -> 'kudos'), 60)
         or (
           jsonb_array_length(old.data -> 'kudos') < 60
           and exists (
             select 1
               from jsonb_array_elements(old.data -> 'kudos') ok
              where not exists (
                select 1
                  from jsonb_array_elements(new.data -> 'kudos') nk
                 where nk ->> 'id' = ok ->> 'id'
              )
           )
         ) then
        raise exception 'Không được phép xoá lời khen (Kudos) của lớp (Fortress Guard).';
      end if;
    end if;

    if jsonb_typeof(old.data -> 'polls') = 'array' then
      if jsonb_typeof(new.data -> 'polls') <> 'array'
         or exists (
           select 1
             from jsonb_array_elements(old.data -> 'polls') op
            where not exists (
              select 1
                from jsonb_array_elements(new.data -> 'polls') np
               where np ->> 'id' = op ->> 'id'
            )
         )
         or exists (
           select 1
             from jsonb_array_elements(new.data -> 'polls') np
            where not exists (
              select 1
                from jsonb_array_elements(old.data -> 'polls') op
               where op ->> 'id' = np ->> 'id'
            )
         )
         or exists (
           select 1
             from jsonb_array_elements(old.data -> 'polls') op
             join jsonb_array_elements(new.data -> 'polls') np
               on np ->> 'id' = op ->> 'id'
            where coalesce(np ->> 'question', '') is distinct from coalesce(op ->> 'question', '')
               or coalesce(np -> 'options', '[]'::jsonb) is distinct from coalesce(op -> 'options', '[]'::jsonb)
               or coalesce(np -> 'closed', 'false'::jsonb) is distinct from coalesce(op -> 'closed', 'false'::jsonb)
               or coalesce(np ->> 'author', '') is distinct from coalesce(op ->> 'author', '')
         ) then
        raise exception 'Học sinh chỉ được bình chọn, không được tạo, sửa hoặc xoá cuộc bình chọn (Fortress Guard).';
      end if;
    end if;
  end if;

  -- Strict DELTA-ONLY `entries` integrity:
  --   * Checks ONLY newly added or modified entries (so existing historical GVCN
  --     entries > 50 pts NEVER break normal student/officer sync!)
  --   * Blocks non-numeric `points` (string `"99999"`, bool, null, object) and
  --     caps non-teacher new entries to `|points| <= 20`.
  --   * Protects ALL already-approved entries against edits/deletes by ANY
  --     non-teacher (including Ban cán sự officers — only GVCN can edit/delete
  --     approved historical points!).
  --   * Restricts regular students to submitting `pending` entries for their
  --     own `studentId` only.
  if jsonb_typeof(old.data -> 'entries') = 'array'
     and jsonb_typeof(new.data -> 'entries') <> 'array' then
    raise exception 'Phát hiện dữ liệu nhật ký điểm không hợp lệ (Fortress Guard).';
  end if;

  if jsonb_typeof(new.data -> 'entries') = 'array' then
    -- Delta check: every NEW or MODIFIED entry must have strict numeric points within [-20, 20]
    if exists (
      select 1
        from jsonb_array_elements(new.data -> 'entries') ne
       where not exists (
         select 1
           from jsonb_array_elements(coalesce(old.data -> 'entries', '[]'::jsonb)) oe
          where oe = ne
       )
         and (
           jsonb_typeof(ne) <> 'object'
           or not (ne ? 'points')
           or jsonb_typeof(ne -> 'points') <> 'number'
           or abs((ne ->> 'points')::numeric) > 20
         )
    ) then
      raise exception 'Phát hiện dữ liệu điểm bất thường hoặc sai kiểu số (Fortress Guard).';
    end if;

    -- NO non-teacher (neither student nor officer) may delete or alter already-approved entries
    if jsonb_typeof(old.data -> 'entries') = 'array' then
      if exists (
        select 1
          from jsonb_array_elements(old.data -> 'entries') oe
         where coalesce(oe ->> 'status', 'approved') = 'approved'
           and not exists (
             select 1
               from jsonb_array_elements(new.data -> 'entries') ne
              where ne ->> 'id' = oe ->> 'id'
                and ne -> 'points' = oe -> 'points'
                and coalesce(ne ->> 'studentId', '') = coalesce(oe ->> 'studentId', '')
                and coalesce(ne ->> 'kind', '') = coalesce(oe ->> 'kind', '')
                and coalesce(ne ->> 'status', 'approved') = coalesce(oe ->> 'status', 'approved')
           )
      ) then
        raise exception 'Chỉ Giáo viên chủ nhiệm mới được chỉnh sửa hoặc xoá mục điểm đã duyệt (Fortress Guard).';
      end if;
    end if;

    -- Additional regular-student restrictions
    if not is_officer and jsonb_typeof(old.data -> 'entries') = 'array' then
      my_sid := nullif(trim(coalesce(public.app_my_student_id(), '')), '');
      if my_sid is null and to_regclass('private.account_credentials') is not null then
        select nullif(trim(coalesce(c.account_id, '')), '')
          into my_sid
          from private.account_credentials c
         where c.auth_user_id = auth.uid()
         limit 1;
      end if;

      -- Regular students cannot delete/modify other existing pending entries either
      if exists (
        select 1
          from jsonb_array_elements(old.data -> 'entries') oe
         where not exists (
           select 1
             from jsonb_array_elements(new.data -> 'entries') ne
            where ne ->> 'id' = oe ->> 'id'
              and ne = oe
         )
      ) then
        raise exception 'Học sinh không được chỉnh sửa hoặc xoá mục điểm có sẵn (Fortress Guard).';
      end if;

      -- Regular students cannot self-approve brand-new entries OR submit for another student (fail closed if unlinked)
      if exists (
        select 1
          from jsonb_array_elements(new.data -> 'entries') ne
         where not exists (
           select 1
             from jsonb_array_elements(old.data -> 'entries') oe
            where oe ->> 'id' = ne ->> 'id'
         )
           and (
             coalesce(ne ->> 'status', 'approved') <> 'pending'
             or my_sid is null
             or coalesce(ne ->> 'studentId', '') <> my_sid
           )
      ) then
        raise exception 'Học sinh chỉ được gửi mục điểm chờ duyệt (pending) cho chính mình (Fortress Guard).';
      end if;
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_class_state_mutation on public.class_state;
create trigger trg_guard_class_state_mutation
  before update on public.class_state
  for each row execute function public.guard_class_state_mutation();

-- -----------------------------------------------------------------------------
-- 5) Privileged Realtime Broadcast Channel Isolation (`realtime.messages`)
-- -----------------------------------------------------------------------------
drop policy if exists "class10t4_admin_broadcast_select" on realtime.messages;
create policy "class10t4_admin_broadcast_select"
  on realtime.messages
  for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'::text
    and realtime.topic() = 'class10t4-admin-v1'
    and public.app_is_member()
  );

drop policy if exists "class10t4_admin_broadcast_insert" on realtime.messages;
create policy "class10t4_admin_broadcast_insert"
  on realtime.messages
  for insert
  to authenticated
  with check (
    realtime.messages.extension = 'broadcast'::text
    and realtime.topic() = 'class10t4-admin-v1'
    and public.app_is_teacher()
  );

-- -----------------------------------------------------------------------------
-- 6) `private.class_state_history` snapshots + GVCN recovery RPCs + log pruning
-- -----------------------------------------------------------------------------
create table if not exists private.class_state_history (
  id bigserial primary key,
  state_id text not null,
  data jsonb not null,
  updated_by uuid,
  captured_at timestamptz not null default now()
);

create index if not exists class_state_history_state_captured_idx
  on private.class_state_history (state_id, captured_at desc);

revoke all on table private.class_state_history from public, anon, authenticated;
grant all on table private.class_state_history to service_role;
grant usage, select on sequence private.class_state_history_id_seq to service_role;

create or replace function private.prune_old_security_records()
returns void
language plpgsql
security definer
set search_path = private
as $$
begin
  if to_regclass('private.security_audit_logs') is not null then
    delete from private.security_audit_logs
     where created_at < now() - interval '90 days';
  end if;

  if to_regclass('private.security_bans') is not null then
    delete from private.security_bans
     where permanent = false
       and banned_until is not null
       and banned_until < now() - interval '30 days';
  end if;
end $$;

revoke all on function private.prune_old_security_records() from public, anon, authenticated;
grant execute on function private.prune_old_security_records() to service_role;

create or replace function private.snapshot_class_state_history()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  last_captured timestamptz;
begin
  if new.id <> 'class10t4' or old.data is not distinct from new.data then
    return new;
  end if;

  select max(captured_at)
    into last_captured
    from private.class_state_history
   where state_id = new.id;

  -- Throttled snapshot (at most once per 5 minutes) to preserve point-in-time recovery
  if last_captured is null or now() - last_captured >= interval '5 minutes' then
    insert into private.class_state_history (state_id, data, updated_by, captured_at)
    values (old.id, old.data, auth.uid(), now());

    -- Retain at most latest 50 snapshots & <= 30 days
    delete from private.class_state_history
     where state_id = old.id
       and (
         captured_at < now() - interval '30 days'
         or id not in (
           select id
             from private.class_state_history
            where state_id = old.id
            order by captured_at desc
            limit 50
         )
       );

    perform private.prune_old_security_records();
  end if;

  return new;
end $$;

drop trigger if exists trg_snapshot_class_state_history on public.class_state;
create trigger trg_snapshot_class_state_history
  after update on public.class_state
  for each row execute function private.snapshot_class_state_history();

create or replace function public.app_class_state_history(
  max_rows int default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  safe_limit int := greatest(1, least(coalesce(max_rows, 20), 50));
  rows_json jsonb;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới được xem lịch sử khôi phục lớp.';
  end if;

  select coalesce(jsonb_agg(item), '[]'::jsonb)
    into rows_json
    from (
      select jsonb_build_object(
        'id', h.id,
        'stateId', h.state_id,
        'updatedBy', h.updated_by,
        'capturedAt', h.captured_at,
        'entryCount', case when jsonb_typeof(h.data -> 'entries') = 'array' then jsonb_array_length(h.data -> 'entries') else 0 end,
        'studentCount', case when jsonb_typeof(h.data -> 'students') = 'array' then jsonb_array_length(h.data -> 'students') else 0 end
      ) as item
      from private.class_state_history h
      where h.state_id = 'class10t4'
      order by h.captured_at desc
      limit safe_limit
    ) sub;

  return jsonb_build_object('ok', true, 'snapshots', rows_json);
end $$;

create or replace function public.app_restore_class_state(
  snapshot_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  snap_data jsonb;
  snap_time timestamptz;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới có quyền khôi phục dữ liệu lớp.';
  end if;

  select h.data, h.captured_at
    into snap_data, snap_time
    from private.class_state_history h
   where h.id = snapshot_id
     and h.state_id = 'class10t4';

  if snap_data is null then
    raise exception 'Không tìm thấy bản sao lưu hợp lệ.';
  end if;

  -- Save current state right before restoring so the restore itself is reversible
  insert into private.class_state_history (state_id, data, updated_by, captured_at)
  select c.id, c.data, auth.uid(), now()
    from public.class_state c
   where c.id = 'class10t4';

  update public.class_state
     set data = snap_data,
         updated_at = now()
   where id = 'class10t4';

  if to_regclass('private.security_audit_logs') is not null then
    insert into private.security_audit_logs (severity, event_type, endpoint, user_id, detail)
    values (
      'warn',
      'class_state_restored_by_teacher',
      'rpc:app_restore_class_state',
      auth.uid(),
      jsonb_build_object('snapshotId', snapshot_id, 'capturedAt', snap_time)
    );
  end if;

  return jsonb_build_object('ok', true, 'restoredSnapshotId', snapshot_id, 'capturedAt', snap_time);
end $$;

revoke all on function public.app_class_state_history(int) from public, anon;
revoke all on function public.app_restore_class_state(bigint) from public, anon;
grant execute on function public.app_class_state_history(int) to authenticated;
grant execute on function public.app_restore_class_state(bigint) to authenticated;

notify pgrst, 'reload schema';

commit;
