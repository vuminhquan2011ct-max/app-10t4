-- =============================================================================
--  Class 10T4 — Private Realtime Broadcast Authorization (`realtime.messages`)
--  File: supabase/migrations/20261201_accounts_reset_private_realtime.sql
--
--  Idempotent migration safe to re-run on staging or production:
--    - Authorizes ONLY approved class members (`public.app_is_member()`) to
--      subscribe (`SELECT`) and broadcast (`INSERT`) on the private Realtime
--      channel `class10t4-live-v1` (carrying `accounts-reset`, `state-updated`,
--      `member-registered`, `photo-added`, `photo-deleted`).
--    - Does NOT run `ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY`
--      because Supabase manages table ownership and RLS is already enabled.
-- =============================================================================

begin;

drop policy if exists "class10t4_live_broadcast_select" on realtime.messages;
create policy "class10t4_live_broadcast_select"
  on realtime.messages
  for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'::text
    and realtime.topic() = 'class10t4-live-v1'
    and public.app_is_member()
  );

drop policy if exists "class10t4_live_broadcast_insert" on realtime.messages;
create policy "class10t4_live_broadcast_insert"
  on realtime.messages
  for insert
  to authenticated
  with check (
    realtime.messages.extension = 'broadcast'::text
    and realtime.topic() = 'class10t4-live-v1'
    and public.app_is_member()
  );

commit;
