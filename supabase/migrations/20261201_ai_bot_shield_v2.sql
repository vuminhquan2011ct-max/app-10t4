-- =============================================================================
--  Class 10T4 — Shield v2: AI-Bot Catcher, Rate Limiter & GVCN Security Radar
--  File: supabase/migrations/20261201_ai_bot_shield_v2.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    1. `private.security_rate_limits` persistent sliding-window rate limiter
--       table (zero `anon`/`authenticated` privileges, `service_role`-only).
--    2. Query-acceleration indexes on `private.security_audit_logs`.
--    3. Strictly GVCN-only (`public.app_is_teacher()`) SECURITY DEFINER RPCs:
--       - `public.app_security_overview(max_logs int)`
--       - `public.app_security_unban(target_ban_key text)`
--       - `public.app_security_ban_manual(target_ban_key, target_ban_type, ban_reason, duration_hours)`
-- =============================================================================

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1) Persistent Per-IP Sliding-Window Rate Limiter (`private.security_rate_limits`)
-- -----------------------------------------------------------------------------
create table if not exists private.security_rate_limits (
  rate_key text primary key,
  hit_count int not null default 1 check (hit_count >= 1),
  window_started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists security_rate_limits_updated_at_idx
  on private.security_rate_limits (updated_at desc);

revoke all on table private.security_rate_limits from public, anon, authenticated;
grant usage on schema private to service_role;
grant all on table private.security_rate_limits to service_role;

-- -----------------------------------------------------------------------------
-- 2) Forensic Query Indexes on `private.security_audit_logs`
-- -----------------------------------------------------------------------------
create index if not exists security_audit_logs_severity_created_idx
  on private.security_audit_logs (severity, created_at desc);

create index if not exists security_audit_logs_event_type_created_idx
  on private.security_audit_logs (event_type, created_at desc);

-- -----------------------------------------------------------------------------
-- 3) GVCN Security Radar Overview RPC (`public.app_security_overview`)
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
  total_active_bans int := 0;
  critical_24h int := 0;
  bots_caught_24h int := 0;
  traps_triggered_24h int := 0;
  total_logs_24h int := 0;
begin
  if not public.app_is_teacher() then
    raise exception 'Chỉ Giáo viên chủ nhiệm mới được xem Trung tâm Radar Bảo mật';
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
      limit 50
    ) sub;

  select count(*)
    into total_active_bans
    from private.security_bans b
   where b.permanent = true
      or (b.banned_until is not null and b.banned_until > now());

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
    'summary', jsonb_build_object(
      'totalActiveBans', total_active_bans,
      'critical24h', critical_24h,
      'botsCaught24h', bots_caught_24h,
      'trapsTriggered24h', traps_triggered_24h,
      'totalLogs24h', total_logs_24h
    ),
    'activeBans', active_bans,
    'recentLogs', recent_logs
  );
end $$;

-- -----------------------------------------------------------------------------
-- 4) GVCN 1-Tap Unban RPC (`public.app_security_unban`)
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

-- -----------------------------------------------------------------------------
-- 5) GVCN Manual Ban RPC (`public.app_security_ban_manual`)
-- -----------------------------------------------------------------------------
create or replace function public.app_security_ban_manual(
  target_ban_key text,
  target_ban_type text default 'ip',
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
  clean_type text := case when target_ban_type in ('ip', 'user', 'device') then target_ban_type else 'ip' end;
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
revoke all on function public.app_security_unban(text) from public, anon;
revoke all on function public.app_security_ban_manual(text, text, text, int) from public, anon;

grant execute on function public.app_security_overview(int) to authenticated;
grant execute on function public.app_security_unban(text) to authenticated;
grant execute on function public.app_security_ban_manual(text, text, text, int) to authenticated;

commit;
