-- =============================================================================
--  Class 10T4 — Timetable Photo Officer-Only RBAC Migration
--  File: supabase/migrations/20261130_timetable_officer_rbac.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    1. Ensure extended metadata columns (`uploader_uid`, `uploader_role`,
--       `uploader_subject`, `file_size`, `category`, `drive_folder_id`,
--       `drive_folder_name`) exist on `public.class_photos`.
--    2. `public.app_is_timetable_photo(caption, category)` helper matching
--       official class timetable photos (`[TKB]` caption tag or `timetable`).
--    3. `public.app_is_class_officer()` SECURITY DEFINER helper returning true
--       for GVCN (`teacher`), Ban cán sự (`editor`), or any approved student
--       assigned officer position(s) / custom permissions in `public.class_state`.
--    4. Drop legacy permissive policies (`Cho phep ca lop dang anh`,
--       `Cho phep ca lop xem anh`, `class_photos public *`) that bypassed RLS,
--       and enforce strict INSERT & DELETE RLS policies so ONLY Ban cán sự &
--       GVCN can publish or replace the class Timetable image, while ALL
--       approved class members continue to SELECT (view) it together.
-- =============================================================================

begin;

alter table public.class_photos
  add column if not exists uploader_uid uuid default auth.uid(),
  add column if not exists uploader_role text not null default 'student',
  add column if not exists uploader_subject text,
  add column if not exists file_size bigint default 0,
  add column if not exists category text default 'class_photo',
  add column if not exists drive_folder_id text default '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
  add column if not exists drive_folder_name text default 'K8T4_app';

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
set search_path = public
as $$
declare
  my_sid text;
  stu jsonb;
begin
  if not public.app_is_member() then
    return false;
  end if;

  if public.app_can_edit() then
    return true;
  end if;

  my_sid := public.app_my_student_id();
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

revoke all on function public.app_is_timetable_photo(text, text) from public, anon;
revoke all on function public.app_is_class_officer() from public, anon;
grant execute on function public.app_is_timetable_photo(text, text) to authenticated;
grant execute on function public.app_is_class_officer() to authenticated;

alter table public.class_photos enable row level security;

drop policy if exists "Cho phep ca lop dang anh" on public.class_photos;
drop policy if exists "Cho phep ca lop xem anh" on public.class_photos;
drop policy if exists "class_photos public read" on public.class_photos;
drop policy if exists "class_photos public insert" on public.class_photos;
drop policy if exists "class_photos public delete" on public.class_photos;
drop policy if exists "class_photos member read" on public.class_photos;
drop policy if exists "class_photos member insert" on public.class_photos;
drop policy if exists "class_photos owner or teacher delete" on public.class_photos;

create policy "class_photos member read" on public.class_photos
  for select to authenticated
  using (public.app_is_member());

create policy "class_photos member insert" on public.class_photos
  for insert to authenticated
  with check (
    public.app_is_member()
    and uploader_uid = auth.uid()
    and image_url ~* '^https?://'
    and (drive_url is null or drive_url ~* '^https?://')
    and (
      not public.app_is_timetable_photo(caption, category)
      or public.app_is_class_officer()
    )
  );

create policy "class_photos owner or teacher delete" on public.class_photos
  for delete to authenticated
  using (
    case
      when public.app_is_timetable_photo(caption, category)
        then public.app_is_class_officer()
      else public.app_is_teacher()
        or (public.app_is_member() and uploader_uid = auth.uid())
    end
  );

notify pgrst, 'reload schema';

commit;
