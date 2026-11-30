-- =============================================================================
--  Class 10T4 — Active Defense, Least Privilege & Data Integrity Migration
--  File: supabase/migrations/20261130_security_active_defense.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    1. Least privilege on `public.profiles` (revoke UPDATE from authenticated).
--    2. `private.security_audit_logs` immutable audit trail table + indexes.
--    3. `private.security_bans` persistent IP/user/device ban table + index.
--    4. Explicit `service_role` privileges on `private` schema & tables/sequences.
--    5. `public.guard_class_state_mutation()` BEFORE UPDATE integrity guard on
--       `public.class_state` blocking non-teachers from tampering with sensitive
--       class slices (`accountsResetAt`, `fundTransactions`, `fundConfig`,
--       `registeredTeachers`, student deletions, or officer positions/grants).
-- =============================================================================

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1) Least Privilege on `public.profiles`
--    Authenticated members can read their own profile (`SELECT` via RLS), but
--    cannot mutate `role`, `status`, or `student_id` directly.
-- -----------------------------------------------------------------------------
revoke update on table public.profiles from authenticated;

-- -----------------------------------------------------------------------------
-- 2) Immutable Security Audit Trail (`private.security_audit_logs`)
-- -----------------------------------------------------------------------------
create table if not exists private.security_audit_logs (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  severity text not null check (severity in ('info', 'warn', 'critical')),
  event_type text not null,
  endpoint text not null,
  ip_hash text,
  user_id uuid,
  login_id text,
  detail jsonb not null default '{}'::jsonb
);

create index if not exists security_audit_logs_created_at_idx
  on private.security_audit_logs (created_at desc);

create index if not exists security_audit_logs_ip_created_idx
  on private.security_audit_logs (ip_hash, created_at desc);

revoke all on table private.security_audit_logs from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3) Active Auto-Ban Registry (`private.security_bans`)
-- -----------------------------------------------------------------------------
create table if not exists private.security_bans (
  ban_key text primary key,
  ban_type text not null check (ban_type in ('ip', 'user', 'device')),
  reason text not null,
  strike_count int not null default 1 check (strike_count >= 1),
  banned_until timestamptz,
  permanent boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists security_bans_banned_until_idx
  on private.security_bans (banned_until)
  where banned_until is not null;

revoke all on table private.security_bans from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) Explicit `service_role` Grants on `private` Schema & Sequences
-- -----------------------------------------------------------------------------
grant usage on schema private to service_role;
grant all on all tables in schema private to service_role;
grant all on all sequences in schema private to service_role;
alter default privileges in schema private grant all on tables to service_role;
alter default privileges in schema private grant all on sequences to service_role;

-- -----------------------------------------------------------------------------
-- 5) `public.class_state` BEFORE UPDATE Integrity Guard
--    Enforced strictly when `new.id = 'class10t4'`, `auth.uid() is not null`,
--    and caller is NOT GVCN (`not public.app_is_teacher()`).
--    Service-role / SECURITY DEFINER RPCs and GVCN remain unaffected.
-- -----------------------------------------------------------------------------
create or replace function public.guard_class_state_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.id <> 'class10t4' then
    return new;
  end if;

  if auth.uid() is null or public.app_is_teacher() then
    return new;
  end if;

  -- Block tampering with reset epoch, fund ledger/config/dues, teacher list, or member tombstones
  if coalesce(new.data -> 'accountsResetAt', 'null'::jsonb)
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
    raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Security Guard).';
  end if;

  -- Block deleting any existing student OR altering any existing student's officer positions/permissions
  if jsonb_typeof(old.data -> 'students') = 'array' then
    if jsonb_typeof(new.data -> 'students') <> 'array' then
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Security Guard).';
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
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Security Guard).';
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
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Security Guard).';
    end if;

    -- Also block newly inserted students from self-assigning officer positions or custom permissions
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
      raise exception 'Phát hiện thay đổi trái phép dữ liệu nhạy cảm của lớp (Security Guard).';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_class_state_mutation on public.class_state;
create trigger trg_guard_class_state_mutation
  before update on public.class_state
  for each row execute function public.guard_class_state_mutation();

commit;
