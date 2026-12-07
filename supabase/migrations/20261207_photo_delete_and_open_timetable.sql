-- =============================================================================
--  Class 10T4 — Complete Photo Delete RBAC & Open Timetable Upload Migration
--  File: supabase/migrations/20261207_photo_delete_and_open_timetable.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    1. Preserves Shield v3 Fortress `private` schema isolation and creates
--       `private.drive_file_owners` (`service_role` only) so `drive-proxy`
--       can verify upload ownership even for draft/attachment uploads not yet
--       stored in `public.class_photos`.
--    2. Ensures `public.class_photos` metadata columns, `uploader_uid` default
--       (`auth.uid()`), and lookup indexes exist.
--    3. Upgrades `public.app_is_class_officer()` (and alias `app_is_timetable_manager()`)
--       to mirror `drive-proxy` officer resolution (`public.profiles`,
--       `private.account_credentials`, and `public.class_state`) while preserving
--       `public.app_is_member()` Shield v3 ban & global lockdown fail-closed checks.
--    4. Opens `public.class_photos` INSERT for Timetable (`[TKB]` / `timetable`)
--       photos to ALL approved class members (`public.app_is_member()`), while
--       preserving `uploader_uid = auth.uid()` and `https?://` URL safety.
--    5. Aligns `public.class_photos` DELETE policy with `drive-proxy` so GVCN
--       (`app_is_teacher()`), Ban cán sự / officers (`app_is_class_officer()`),
--       and the photo's uploader (`app_is_member() and uploader_uid = auth.uid()`)
--       can cleanly delete both regular and timetable photos (including legacy
--       `uploader_uid IS NULL` rows for GVCN / officers).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) Preserve `private` schema isolation + `private.drive_file_owners` registry
-- -----------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists private.drive_file_owners (
  drive_file_id text primary key,
  uploader_uid uuid references auth.users(id) on delete set null,
  category text not null default '',
  file_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists drive_file_owners_uploader_uid_idx
  on private.drive_file_owners (uploader_uid)
  where uploader_uid is not null;

revoke all on table private.drive_file_owners from public, anon, authenticated;
grant all on table private.drive_file_owners to service_role;

-- -----------------------------------------------------------------------------
-- 2) Ensure `public.class_photos` schema columns, defaults, and lookup indexes
-- -----------------------------------------------------------------------------
alter table public.class_photos
  add column if not exists uploader_uid uuid default auth.uid(),
  add column if not exists uploader_role text not null default 'student',
  add column if not exists uploader_subject text,
  add column if not exists file_size bigint default 0,
  add column if not exists category text default 'class_photo',
  add column if not exists drive_folder_id text default '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
  add column if not exists drive_folder_name text default 'K8T4_app';

alter table public.class_photos
  alter column uploader_uid set default auth.uid();

create index if not exists class_photos_drive_file_id_idx
  on public.class_photos (drive_file_id)
  where drive_file_id is not null;

create index if not exists class_photos_uploader_uid_idx
  on public.class_photos (uploader_uid)
  where uploader_uid is not null;

-- -----------------------------------------------------------------------------
-- 3) Timetable tag matcher & Officer helper (preserves Shield v3 app_is_member())
-- -----------------------------------------------------------------------------
create or replace function public.app_is_timetable_photo(
  p_caption text,
  p_category text
) returns boolean
language sql
immutable
as $$
  select coalesce(p_caption, '') ~* '\[tkb\]'
      or lower(trim(coalesce(p_category, ''))) = 'timetable';
$$;

create or replace function public.app_is_class_officer() returns boolean
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  my_sid text;
  cred_match boolean := false;
  stu jsonb;
begin
  -- Always fail closed on Shield v3 bans, blocked/rejected status, or Global Lockdown
  if not public.app_is_member() then
    return false;
  end if;

  if public.app_can_edit() then
    return true;
  end if;

  -- Mirror `drive-proxy` lookup against `private.account_credentials` when available
  if to_regclass('private.account_credentials') is not null then
    select exists (
      select 1
        from private.account_credentials ac
       where ac.auth_user_id = auth.uid()
         and (
           ac.kind = 'teacher'
           or exists (
             select 1
               from unnest(coalesce(ac.positions, '{}'::text[])) p
              where trim(p) <> ''
           )
           or exists (
             select 1
               from unnest(coalesce(ac.custom_permissions, '{}'::text[])) g
              where trim(g) <> ''
           )
         )
    ) into cred_match;

    if cred_match then
      return true;
    end if;

    select nullif(trim(ac.account_id), '')
      into my_sid
      from private.account_credentials ac
     where ac.auth_user_id = auth.uid()
     limit 1;
  end if;

  if my_sid is null or trim(my_sid) = '' then
    my_sid := public.app_my_student_id();
  end if;

  if my_sid is null or trim(my_sid) = '' then
    return false;
  end if;

  select s
    into stu
    from public.class_state c,
         jsonb_array_elements(coalesce(c.data -> 'students', '[]'::jsonb)) s
   where c.id = 'class10t4'
     and s ->> 'id' = my_sid
   limit 1;

  if stu is null then
    return false;
  end if;

  return nullif(trim(coalesce(stu ->> 'position', '')), '') is not null
      or (
        jsonb_typeof(stu -> 'positions') = 'array'
        and exists (
          select 1
            from jsonb_array_elements_text(stu -> 'positions') p
           where trim(p) <> ''
        )
      )
      or (
        jsonb_typeof(stu -> 'customPermissions') = 'array'
        and exists (
          select 1
            from jsonb_array_elements_text(stu -> 'customPermissions') g
           where trim(g) <> ''
        )
      );
end $$;

create or replace function public.app_is_timetable_manager() returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.app_is_class_officer();
$$;

revoke all on function public.app_is_timetable_photo(text, text) from public, anon;
revoke all on function public.app_is_class_officer() from public, anon;
revoke all on function public.app_is_timetable_manager() from public, anon;
grant execute on function public.app_is_timetable_photo(text, text) to authenticated;
grant execute on function public.app_is_class_officer() to authenticated;
grant execute on function public.app_is_timetable_manager() to authenticated;

-- -----------------------------------------------------------------------------
-- 4) `public.class_photos` RLS: Open Timetable INSERT + Clean Owner/Officer/GVCN DELETE
-- -----------------------------------------------------------------------------
alter table public.class_photos enable row level security;

revoke all on table public.class_photos from public, anon;
grant select, insert, delete on table public.class_photos to authenticated;

drop policy if exists "Cho phep ca lop dang anh" on public.class_photos;
drop policy if exists "Cho phep ca lop xem anh" on public.class_photos;
drop policy if exists "class_photos public read" on public.class_photos;
drop policy if exists "class_photos public insert" on public.class_photos;
drop policy if exists "class_photos public delete" on public.class_photos;
drop policy if exists "class_photos member read" on public.class_photos;
drop policy if exists "class_photos member insert" on public.class_photos;
drop policy if exists "class_photos owner or teacher delete" on public.class_photos;
drop policy if exists "class_photos member or officer delete" on public.class_photos;

-- All approved, non-banned class members (respecting Shield v3 Global Lockdown) can read photos
create policy "class_photos member read" on public.class_photos
  for select to authenticated
  using (public.app_is_member());

-- Open to ALL approved class members (`student`, `editor`, `subject_teacher`, `teacher`) for BOTH
-- regular class gallery uploads AND Timetable (`[TKB]` / `timetable`) uploads!
create policy "class_photos member insert" on public.class_photos
  for insert to authenticated
  with check (
    public.app_is_member()
    and uploader_uid = auth.uid()
    and image_url ~* '^https?://'
    and (drive_url is null or drive_url ~* '^https?://')
  );

-- Clean DELETE policy aligned with `drive-proxy`:
-- - GVCN (`app_is_teacher()`) can delete any row (including legacy `uploader_uid IS NULL`)
-- - Ban cán sự / officers (`app_is_class_officer()`, gated by `app_is_member()`) can delete any row
-- - Any approved member (`app_is_member()`) can delete rows they uploaded (`uploader_uid = auth.uid()`)
--   (Server-side timetable replacement via `drive-proxy` uses `service_role` to atomically remove older `[TKB]` rows.)
create policy "class_photos owner or teacher delete" on public.class_photos
  for delete to authenticated
  using (
    public.app_is_teacher()
    or public.app_is_class_officer()
    or (public.app_is_member() and uploader_uid = auth.uid())
  );

notify pgrst, 'reload schema';

commit;
