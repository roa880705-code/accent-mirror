-- DRAFT ONLY. Never apply to production without verified RPC/client rollout.
-- Blocks old app versions from direct writes; their data remains local.
-- Requires a review of ALL alternate mutation paths (RPCs, admin tasks,
-- service-role clients), real-device tests and user-approved cutover.
begin;
lock table public.app_data in access exclusive mode;

revoke insert, update, delete, truncate, trigger on public.app_data from public, anon, authenticated;
revoke insert (user_id, key, value, updated_at), update (user_id, key, value, updated_at)
  on public.app_data from public, anon, authenticated;

-- Fail the entire transaction if any inherited grant still permits a write.
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r,'public.app_data','INSERT') or
       has_table_privilege(r,'public.app_data','UPDATE') or
       has_table_privilege(r,'public.app_data','DELETE') or
       has_table_privilege(r,'public.app_data','TRUNCATE') or
       has_table_privilege(r,'public.app_data','TRIGGER') or
       has_any_column_privilege(r,'public.app_data','INSERT') or
       has_any_column_privilege(r,'public.app_data','UPDATE') then
      raise exception 'Unexpected inherited mutation grant for %', r;
    end if;
  end loop;
end
$$;
-- Do not remove existing RLS or read access. Existing daily snapshots remain.
commit;
