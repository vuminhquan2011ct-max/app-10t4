-- =============================================================================
--  Class 10T4 — Additive Performance Indexes & Lockout Maintenance Migration
--  File: supabase/migrations/20261130_perf_indexes.sql
--
--  SAFETY & SECURITY GUARANTEE:
--  - 100% additive & idempotent (`IF NOT EXISTS`, guarded table existence checks).
--  - Preserves ALL P0-B security hardening (`20261127_p0b_security_hardening.sql`):
--    does NOT weaken any RLS policy, table grant, or `private` schema isolation.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) `public.profiles` — Covering Index for Hot RLS Helper Functions
--    `app_is_member()`, `app_is_teacher()`, `app_can_edit()`, `app_my_student_id()`,
--    `app_can_view_private()` execute on every PostgREST row check.
--    Including `(role, student_id, can_view_private)` with `WHERE status = 'approved'`
--    enables Index-Only Scans with zero heap fetches.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.profiles') is not null then
    execute $sql$
      create index if not exists profiles_approved_rls_covering_idx
        on public.profiles (id)
        include (role, student_id, can_view_private)
        where status = 'approved'
    $sql$;

    execute $sql$
      create index if not exists profiles_lower_email_idx
        on public.profiles (lower(email))
        where email is not null
    $sql$;

    execute $sql$
      create index if not exists profiles_status_role_idx
        on public.profiles (status, role)
    $sql$;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2) `public.class_photos` — Composite Indexes for Category/Type Pagination
--    Supports fast `ORDER BY created_at DESC LIMIT 200` and filtered gallery tabs
--    alongside existing `class_photos_created_at_idx`, `drive_file_id`, `uploader_uid`.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.class_photos') is not null then
    execute $sql$
      create index if not exists class_photos_created_at_id_desc_idx
        on public.class_photos (created_at desc, id desc)
    $sql$;

    execute $sql$
      create index if not exists class_photos_category_created_at_idx
        on public.class_photos (category, created_at desc)
    $sql$;

    execute $sql$
      create index if not exists class_photos_item_type_created_at_idx
        on public.class_photos (item_type, created_at desc)
    $sql$;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 3) `public.class_feedback` — Chronological & Per-Author RLS Indexes
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.class_feedback') is not null then
    execute $sql$
      create index if not exists class_feedback_created_at_desc_idx
        on public.class_feedback (created_at desc)
    $sql$;

    execute $sql$
      create index if not exists class_feedback_author_created_at_idx
        on public.class_feedback (author_id, created_at desc)
    $sql$;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4) `public.teacher_emails` — Functional Case-Insensitive Lookup Index
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.teacher_emails') is not null then
    execute $sql$
      create index if not exists teacher_emails_lower_email_idx
        on public.teacher_emails (lower(email))
    $sql$;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 5) `private.teacher_invite_codes` & `private.security_lockouts`
--    Fast active-invite hash lookup and stale lockout row pruning helper
--    (strictly isolated inside `private` schema with zero public/anon/auth grants).
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('private.teacher_invite_codes') is not null then
    execute $sql$
      create index if not exists teacher_invite_codes_active_hash_idx
        on private.teacher_invite_codes (code_hash)
        where revoked = false
    $sql$;
  end if;

  if to_regclass('private.security_lockouts') is not null then
    execute $sql$
      create index if not exists security_lockouts_updated_at_idx
        on private.security_lockouts (updated_at)
    $sql$;

    execute $sql$
      create or replace function private.prune_expired_security_lockouts(
        retention interval default interval '7 days'
      )
      returns bigint
      language plpgsql
      security definer
      set search_path = private
      as $fn$
      declare
        deleted_rows bigint := 0;
      begin
        delete from private.security_lockouts
         where updated_at < now() - retention
           and (locked_until is null or locked_until < now());
        get diagnostics deleted_rows = row_count;
        return deleted_rows;
      end $fn$;
    $sql$;

    execute 'revoke all on function private.prune_expired_security_lockouts(interval) from public, anon, authenticated';
  end if;
end $$;

commit;
