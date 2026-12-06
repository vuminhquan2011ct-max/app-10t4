-- =============================================================================
--  Class 10T4 — Shield v3 FORTRESS: 4D Device Quarantine, Global Panic Mode,
--  Atomic Rate Limiter, Role Separation & Database-Kernel RLS Enforcement
--  File: supabase/migrations/20261206_shield_v3_fortress.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    1. Strictly separates `subject_teacher` from GVCN `teacher` in `public.profiles`
--       so `app_is_teacher()` authorizes ONLY Homeroom Teachers (GVCN).
--    2. Expands `private.security_bans.ban_type` to support 4D quarantine:
--       `('ip', 'user', 'device', 'fp')`.
--    3. Creates `private.security_system_state` (Global Emergency Panic Lockdown).
--    4. Creates `private.security_devices` (Connected & Quarantined Device Registry).
--    5. Adds atomic `private.increment_rate_limit(text, int)` eliminating burst races.
--    6. Hardens `public.app_is_member()` at the PostgreSQL kernel level to fail closed
--       immediately for any user in `private.security_bans` OR during Global Lockdown
--       (while preserving GVCN `teacher` emergency access).
--    7. Expands `public.guard_class_state_mutation()` to also protect `classInfo`,
--       GVCN announcements, and abnormal point injection (`|points| > 50`).
--    8. Adds/upgrades GVCN-only Fortress Command Center RPCs:
--       - `public.app_security_overview(max_logs int)`
--       - `public.app_security_quarantine_device(...)`
--       - `public.app_security_toggle_lockdown(boolean, text)`
--       - `public.app_security_unban(text)`
--       - `public.app_security_ban_manual(text, text, text, int)`
-- =============================================================================

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1) Strict Role Separation on `public.profiles` (`subject_teacher` != GVCN `teacher`)
-- -----------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('teacher', 'subject_teacher', 'editor', 'student'));

revoke update on table public.profiles from authenticated;

-- -----------------------------------------------------------------------------
-- 2) Expand `private.security_bans` to 4D Ban Types (`ip`, `user`, `device`, `fp`)
-- -----------------------------------------------------------------------------
alter table private.security_bans drop constraint if exists security_bans_ban_type_check;
alter table private.security_bans
  add constraint security_bans_ban_type_check
  check (ban_type in ('ip', 'user', 'device', 'fp'));

-- -----------------------------------------------------------------------------
-- 3) Global Emergency Panic Mode State (`private.security_system_state`)
-- -----------------------------------------------------------------------------
create table if not exists private.security_system_state (
  id text primary key,
  lockdown_active boolean not null default false,
  lockdown_reason text,
  activated_by uuid references auth.users(id) on delete set null,
  activated_at timestamptz,
  updated_at timestamptz not null default now()
);

insert into private.security_system_state (id, lockdown_active)
values ('global', false)
on conflict (id) do nothing;

revoke all on table private.security_system_state from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) Connected & Quarantined Device Registry (`private.security_devices`)
-- -----------------------------------------------------------------------------
create table if not exists private.security_devices (
  device_hash text primary key,
  fp_hash text,
  ip_hash text,
  user_id uuid references auth.users(id) on delete set null,
  login_id text,
  display_name text,
  platform text not null default 'unknown',
  user_agent text,
  country text,
  risk_score int not null default 0 check (risk_score >= 0 and risk_score <= 100),
  quarantined boolean not null default false,
  quarantine_reason text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists security_devices_last_seen_idx
  on private.security_devices (last_seen_at desc);

create index if not exists security_devices_fp_hash_idx
  on private.security_devices (fp_hash)
  where fp_hash is not null;

create index if not exists security_devices_user_id_idx
  on private.security_devices (user_id)
  where user_id is not null;

revoke all on table private.security_devices from public, anon, authenticated;

-- Explicit `service_role` grants on `private` schema & new tables
grant usage on schema private to service_role;
grant all on table private.security_system_state to service_role;
grant all on table private.security_devices to service_role;

-- -----------------------------------------------------------------------------
-- 5) Atomic Sliding-Window Rate Limiter (`private.increment_rate_limit`)
-- -----------------------------------------------------------------------------
create or replace function private.increment_rate_limit(
  p_rate_key text,
  p_window_ms int default 60000
)
returns jsonb
language plpgsql
security definer
set search_path = private
as $$
declare
  safe_window interval := make_interval(secs => greatest(1, coalesce(p_window_ms, 60000)) / 1000.0);
  v_hit_count int;
  v_window_start timestamptz;
begin
  insert into private.security_rate_limits (rate_key, hit_count, window_started_at, updated_at)
  values (p_rate_key, 1, now(), now())
  on conflict (rate_key) do update set
    hit_count = case
      when now() - private.security_rate_limits.window_started_at >= safe_window then 1
      else private.security_rate_limits.hit_count + 1
    end,
    window_started_at = case
      when now() - private.security_rate_limits.window_started_at >= safe_window then now()
      else private.security_rate_limits.window_started_at
    end,
    updated_at = now()
  returning hit_count, window_started_at
    into v_hit_count, v_window_start;

  return jsonb_build_object(
    'hit_count', v_hit_count,
    'window_started_at', v_window_start
  );
end $$;

revoke all on function private.increment_rate_limit(text, int) from public, anon, authenticated;
grant execute on function private.increment_rate_limit(text, int) to service_role;

-- -----------------------------------------------------------------------------
-- 6) Kernel-Level `public.app_is_member()` Hardening
--    Immediately denies ALL PostgREST/RPC/Realtime access when:
--      (a) Profile is not `approved`, OR
--      (b) `user:<auth.uid()>` has an active ban in `private.security_bans`, OR
--      (c) Global Emergency Panic Mode is ON and caller is NOT GVCN `teacher`.
-- -----------------------------------------------------------------------------
create or replace function public.app_is_member() returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.status = 'approved'
       and not exists (
         select 1
           from private.security_bans b
          where b.ban_key = 'user:' || auth.uid()::text
            and (b.permanent = true or (b.banned_until is not null and b.banned_until > now()))
       )
       and (
         p.role = 'teacher'
         or not exists (
           select 1
             from private.security_system_state s
            where s.id = 'global'
              and s.lockdown_active = true
         )
       )
  );
$$;

revoke all on function public.app_is_member() from public, anon;
grant execute on function public.app_is_member() to authenticated;

-- -----------------------------------------------------------------------------
-- 7) Expanded `public.guard_class_state_mutation()` Integrity Trigger
--    Blocks non-teachers from altering sensitive class slices, classInfo,
--    GVCN-authored announcements, or injecting impossible point values.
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

  -- Block tampering with classInfo, reset epoch, fund ledger/config/dues, teacher list, or member tombstones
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

  -- Block non-teachers from injecting abnormal point spikes (|points| > 50)
  if jsonb_typeof(new.data -> 'entries') = 'array' then
    if exists (
      select 1
        from jsonb_array_elements(new.data -> 'entries') ne
       where jsonb_typeof(ne -> 'points') = 'number'
         and abs((ne ->> 'points')::numeric) > 50
    ) then
      raise exception 'Phát hiện dữ liệu điểm bất thường vượt ngưỡng cho phép (Fortress Guard).';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_class_state_mutation on public.class_state;
create trigger trg_guard_class_state_mutation
  before update on public.class_state
  for each row execute function public.guard_class_state_mutation();

-- -----------------------------------------------------------------------------
-- 8) Upgraded GVCN Fortress Overview RPC (`public.app_security_overview`)
-- -----------------------------------------------------------------------------
create or replace function public.app_security_overview(
  max_logs int default 40
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  safe_limit int := greatest(5, least(coalesce(max_logs, 40), 100));
  active_bans jsonb;
  recent_logs jsonb;
  monitored_devices jsonb;
  lockdown_obj jsonb;
  total_active_bans int := 0;
  devices_quarantined int := 0;
  total_devices int := 0;
  critical_24h int := 0;
  bots_caught_24h int := 0;
  traps_triggered_24h int := 0;
  total_logs_24h int := 0;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới được xem Trung tâm Pháo đài Bảo mật';
  end if;

  select jsonb_build_object(
    'active', coalesce(s.lockdown_active, false),
    'reason', s.lockdown_reason,
    'activatedAt', s.activated_at
  )
    into lockdown_obj
    from private.security_system_state s
   where s.id = 'global';

  if lockdown_obj is null then
    lockdown_obj := jsonb_build_object('active', false, 'reason', null, 'activatedAt', null);
  end if;

  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
    into active_bans
    from (
      select jsonb_build_object(
        'banKey', b.ban_key,
        'banType', b.ban_type,
        'reason', b.reason,
        'strikeCount', b.strike_count,
        'bannedUntil', b.banned_until,
        'permanent', b.permanent,
        'updatedAt', b.updated_at
      ) as row_obj
      from private.security_bans b
      where b.permanent = true
         or (b.banned_until is not null and b.banned_until > now())
      order by b.updated_at desc
      limit 60
    ) sub;

  select count(*)
    into total_active_bans
    from private.security_bans b
   where b.permanent = true
      or (b.banned_until is not null and b.banned_until > now());

  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
    into monitored_devices
    from (
      select jsonb_build_object(
        'deviceHash', d.device_hash,
        'fpHash', d.fp_hash,
        'ipHash', d.ip_hash,
        'userId', d.user_id,
        'loginId', d.login_id,
        'displayName', d.display_name,
        'platform', d.platform,
        'userAgent', d.user_agent,
        'country', d.country,
        'riskScore', d.risk_score,
        'quarantined', d.quarantined,
        'quarantineReason', d.quarantine_reason,
        'firstSeenAt', d.first_seen_at,
        'lastSeenAt', d.last_seen_at
      ) as row_obj
      from private.security_devices d
      order by d.quarantined desc, d.last_seen_at desc
      limit 40
    ) sub;

  select
    count(*),
    count(*) filter (where quarantined = true)
    into total_devices, devices_quarantined
    from private.security_devices;

  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
    into recent_logs
    from (
      select jsonb_build_object(
        'id', l.id,
        'createdAt', l.created_at,
        'severity', l.severity,
        'eventType', l.event_type,
        'endpoint', l.endpoint,
        'ipHashPrefix', left(coalesce(l.ip_hash, ''), 12),
        'userId', l.user_id,
        'loginId', l.login_id,
        'detail', l.detail
      ) as row_obj
      from private.security_audit_logs l
      order by l.created_at desc
      limit safe_limit
    ) sub;

  select
    count(*) filter (where created_at >= now() - interval '24 hours'),
    count(*) filter (where created_at >= now() - interval '24 hours' and severity = 'critical'),
    count(*) filter (
      where created_at >= now() - interval '24 hours'
        and (
          event_type ilike '%ai_bot%'
          or event_type ilike '%headless%'
          or event_type ilike '%scanner%'
          or event_type ilike '%automation%'
          or event_type ilike '%injection%'
          or event_type ilike '%ssrf%'
          or event_type ilike '%tamper%'
          or event_type ilike '%disguise%'
        )
    ),
    count(*) filter (
      where created_at >= now() - interval '24 hours'
        and (
          event_type ilike 'trap_%'
          or event_type ilike '%honeypot%'
        )
    )
    into total_logs_24h, critical_24h, bots_caught_24h, traps_triggered_24h
    from private.security_audit_logs;

  return jsonb_build_object(
    'generatedAt', now(),
    'lockdown', lockdown_obj,
    'summary', jsonb_build_object(
      'totalActiveBans', total_active_bans,
      'devicesQuarantined', devices_quarantined,
      'totalDevices', total_devices,
      'critical24h', critical_24h,
      'botsCaught24h', bots_caught_24h,
      'trapsTriggered24h', traps_triggered_24h,
      'totalLogs24h', total_logs_24h
    ),
    'activeBans', active_bans,
    'devices', monitored_devices,
    'recentLogs', recent_logs
  );
end $$;

-- -----------------------------------------------------------------------------
-- 9) GVCN 1-Tap Full Machine Quarantine RPC (`public.app_security_quarantine_device`)
--    Atomically locks Device ID + Fingerprint + IP + User Account (never GVCN self!)
-- -----------------------------------------------------------------------------
create or replace function public.app_security_quarantine_device(
  target_device_hash text,
  target_fp_hash text default null,
  target_ip_hash text default null,
  target_user_id uuid default null,
  ban_reason text default 'GVCN kích hoạt Khóa máy từ Trung tâm Pháo đài 10T4',
  duration_hours int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_dev text := trim(coalesce(target_device_hash, ''));
  clean_fp text := nullif(trim(coalesce(target_fp_hash, '')), '');
  clean_ip text := nullif(trim(coalesce(target_ip_hash, '')), '');
  clean_reason text := left(coalesce(nullif(trim(ban_reason), ''), 'GVCN khóa thiết bị'), 240);
  is_perm boolean := coalesce(duration_hours, 0) <= 0;
  until_ts timestamptz := case
    when is_perm then null
    else now() + make_interval(hours => least(greatest(duration_hours, 1), 8760))
  end;
  safe_uid uuid := case when target_user_id is not null and target_user_id <> auth.uid() then target_user_id else null end;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới có quyền Khóa máy bảo mật';
  end if;

  if clean_dev = '' then
    raise exception 'Thiếu mã thiết bị cần khóa';
  end if;

  -- 1. Ban Device ID
  insert into private.security_bans (ban_key, ban_type, reason, strike_count, banned_until, permanent, updated_at)
  values ('device:' || clean_dev, 'device', clean_reason, 1, until_ts, is_perm, now())
  on conflict (ban_key) do update set
    reason = excluded.reason,
    strike_count = private.security_bans.strike_count + 1,
    banned_until = excluded.banned_until,
    permanent = excluded.permanent,
    updated_at = now();

  -- 2. Ban Hardware/Browser Fingerprint (survives browser storage wipe + IP rotation!)
  if clean_fp is not null then
    insert into private.security_bans (ban_key, ban_type, reason, strike_count, banned_until, permanent, updated_at)
    values ('fp:' || clean_fp, 'fp', clean_reason, 1, until_ts, is_perm, now())
    on conflict (ban_key) do update set
      reason = excluded.reason,
      strike_count = private.security_bans.strike_count + 1,
      banned_until = excluded.banned_until,
      permanent = excluded.permanent,
      updated_at = now();
  end if;

  -- 3. Ban IP hash (when provided)
  if clean_ip is not null then
    insert into private.security_bans (ban_key, ban_type, reason, strike_count, banned_until, permanent, updated_at)
    values ('ip:' || clean_ip, 'ip', clean_reason, 1, until_ts, is_perm, now())
    on conflict (ban_key) do update set
      reason = excluded.reason,
      strike_count = private.security_bans.strike_count + 1,
      banned_until = excluded.banned_until,
      permanent = excluded.permanent,
      updated_at = now();
  end if;

  -- 4. Ban associated user account & block profile (NEVER self-lock GVCN)
  if safe_uid is not null then
    insert into private.security_bans (ban_key, ban_type, reason, strike_count, banned_until, permanent, updated_at)
    values ('user:' || safe_uid::text, 'user', clean_reason, 1, until_ts, is_perm, now())
    on conflict (ban_key) do update set
      reason = excluded.reason,
      strike_count = private.security_bans.strike_count + 1,
      banned_until = excluded.banned_until,
      permanent = excluded.permanent,
      updated_at = now();

    update public.profiles
       set status = 'blocked',
           updated_at = now()
     where id = safe_uid
       and id <> auth.uid();
  end if;

  -- 5. Mark device record as quarantined
  update private.security_devices
     set quarantined = true,
         quarantine_reason = clean_reason,
         risk_score = 100
   where device_hash = clean_dev
      or (clean_fp is not null and fp_hash = clean_fp);

  -- 6. Immutable critical audit log
  insert into private.security_audit_logs (
    severity,
    event_type,
    endpoint,
    ip_hash,
    user_id,
    detail
  ) values (
    'critical',
    'quarantine_device_by_teacher',
    'rpc:app_security_quarantine_device',
    clean_ip,
    auth.uid(),
    jsonb_build_object(
      'targetDeviceHashPrefix', left(clean_dev, 12),
      'targetFpHashPrefix', left(coalesce(clean_fp, ''), 12),
      'targetUserId', safe_uid,
      'reason', clean_reason,
      'permanent', is_perm,
      'bannedUntil', until_ts
    )
  );

  return jsonb_build_object(
    'ok', true,
    'deviceHash', clean_dev,
    'permanent', is_perm,
    'bannedUntil', until_ts
  );
end $$;

-- -----------------------------------------------------------------------------
-- 10) GVCN Global Emergency Panic Lockdown Toggle (`public.app_security_toggle_lockdown`)
-- -----------------------------------------------------------------------------
create or replace function public.app_security_toggle_lockdown(
  enable_lockdown boolean,
  lockdown_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_reason text := left(coalesce(nullif(trim(lockdown_reason), ''), 'GVCN bật Phong tỏa Khẩn cấp toàn hệ thống Lớp 10T4'), 240);
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới có quyền bật/tắt Phong tỏa Khẩn cấp';
  end if;

  insert into private.security_system_state (
    id,
    lockdown_active,
    lockdown_reason,
    activated_by,
    activated_at,
    updated_at
  ) values (
    'global',
    coalesce(enable_lockdown, false),
    case when coalesce(enable_lockdown, false) then clean_reason else null end,
    case when coalesce(enable_lockdown, false) then auth.uid() else null end,
    case when coalesce(enable_lockdown, false) then now() else null end,
    now()
  )
  on conflict (id) do update set
    lockdown_active = excluded.lockdown_active,
    lockdown_reason = excluded.lockdown_reason,
    activated_by = excluded.activated_by,
    activated_at = excluded.activated_at,
    updated_at = now();

  insert into private.security_audit_logs (
    severity,
    event_type,
    endpoint,
    user_id,
    detail
  ) values (
    case when coalesce(enable_lockdown, false) then 'critical' else 'info' end,
    case when coalesce(enable_lockdown, false) then 'global_lockdown_enabled' else 'global_lockdown_disabled' end,
    'rpc:app_security_toggle_lockdown',
    auth.uid(),
    jsonb_build_object('active', coalesce(enable_lockdown, false), 'reason', clean_reason)
  );

  return jsonb_build_object(
    'ok', true,
    'active', coalesce(enable_lockdown, false),
    'reason', case when coalesce(enable_lockdown, false) then clean_reason else null end
  );
end $$;

-- -----------------------------------------------------------------------------
-- 11) Upgrade `app_security_unban` & `app_security_ban_manual` for 4D Keys (`fp` & `devices`)
-- -----------------------------------------------------------------------------
create or replace function public.app_security_unban(
  target_ban_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_key text := trim(coalesce(target_ban_key, ''));
  deleted_count int := 0;
  restored_profile boolean := false;
  target_uid uuid;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới có quyền gỡ khóa bảo mật';
  end if;

  if clean_key = '' then
    raise exception 'Thiếu mã đối tượng cần gỡ khóa';
  end if;

  delete from private.security_bans
   where ban_key = clean_key;
  get diagnostics deleted_count = row_count;

  if clean_key ~* '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    target_uid := substring(clean_key from 6)::uuid;
    update public.profiles
       set status = 'approved',
           updated_at = now()
     where id = target_uid
       and status = 'blocked';
    restored_profile := found;
    update private.security_devices
       set quarantined = false,
           quarantine_reason = null
     where user_id = target_uid;
  elsif clean_key like 'device:%' then
    update private.security_devices
       set quarantined = false,
           quarantine_reason = null
     where device_hash = substring(clean_key from 8);
  elsif clean_key like 'fp:%' then
    update private.security_devices
       set quarantined = false,
           quarantine_reason = null
     where fp_hash = substring(clean_key from 4);
  end if;

  insert into private.security_audit_logs (
    severity,
    event_type,
    endpoint,
    user_id,
    detail
  ) values (
    'info',
    'manual_unban_by_teacher',
    'rpc:app_security_unban',
    auth.uid(),
    jsonb_build_object(
      'targetBanKey', clean_key,
      'deletedCount', deleted_count,
      'restoredProfile', restored_profile
    )
  );

  return jsonb_build_object(
    'ok', true,
    'removed', deleted_count > 0,
    'restoredProfile', restored_profile
  );
end $$;

create or replace function public.app_security_ban_manual(
  target_ban_key text,
  target_ban_type text default 'device',
  ban_reason text default 'GVCN khóa thủ công',
  duration_hours int default 24
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  clean_key text := trim(coalesce(target_ban_key, ''));
  clean_type text := case when target_ban_type in ('ip', 'user', 'device', 'fp') then target_ban_type else 'device' end;
  clean_reason text := left(coalesce(nullif(trim(ban_reason), ''), 'GVCN khóa thủ công'), 240);
  is_perm boolean := coalesce(duration_hours, 24) <= 0;
  until_ts timestamptz := case when is_perm then null else now() + make_interval(hours => least(greatest(duration_hours, 1), 8760)) end;
  target_uid uuid;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới có quyền khóa thủ công';
  end if;

  if clean_key = '' then
    raise exception 'Thiếu mã đối tượng cần khóa';
  end if;

  insert into private.security_bans (
    ban_key,
    ban_type,
    reason,
    strike_count,
    banned_until,
    permanent,
    updated_at
  ) values (
    clean_key,
    clean_type,
    clean_reason,
    1,
    until_ts,
    is_perm,
    now()
  )
  on conflict (ban_key) do update set
    reason = excluded.reason,
    strike_count = private.security_bans.strike_count + 1,
    banned_until = excluded.banned_until,
    permanent = excluded.permanent,
    updated_at = now();

  if clean_key ~* '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    target_uid := substring(clean_key from 6)::uuid;
    update public.profiles
       set status = 'blocked',
           updated_at = now()
     where id = target_uid
       and id <> auth.uid();
  elsif clean_key like 'device:%' then
    update private.security_devices
       set quarantined = true,
           quarantine_reason = clean_reason,
           risk_score = 100
     where device_hash = substring(clean_key from 8);
  end if;

  insert into private.security_audit_logs (
    severity,
    event_type,
    endpoint,
    user_id,
    detail
  ) values (
    'warn',
    'manual_ban_by_teacher',
    'rpc:app_security_ban_manual',
    auth.uid(),
    jsonb_build_object(
      'targetBanKey', clean_key,
      'banType', clean_type,
      'reason', clean_reason,
      'permanent', is_perm,
      'bannedUntil', until_ts
    )
  );

  return jsonb_build_object(
    'ok', true,
    'banKey', clean_key,
    'permanent', is_perm,
    'bannedUntil', until_ts
  );
end $$;

revoke all on function public.app_security_overview(int) from public, anon;
revoke all on function public.app_security_quarantine_device(text, text, text, uuid, text, int) from public, anon;
revoke all on function public.app_security_toggle_lockdown(boolean, text) from public, anon;
revoke all on function public.app_security_unban(text) from public, anon;
revoke all on function public.app_security_ban_manual(text, text, text, int) from public, anon;

grant execute on function public.app_security_overview(int) to authenticated;
grant execute on function public.app_security_quarantine_device(text, text, text, uuid, text, int) to authenticated;
grant execute on function public.app_security_toggle_lockdown(boolean, text) to authenticated;
grant execute on function public.app_security_unban(text) to authenticated;
grant execute on function public.app_security_ban_manual(text, text, text, int) to authenticated;

notify pgrst, 'reload schema';

commit;
