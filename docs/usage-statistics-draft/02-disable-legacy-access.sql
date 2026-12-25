-- DRAFT ONLY: close legacy client access after authorized cutover review.
-- Preserve all rows, table definitions, planner data and backups.
begin;
do $$
declare t text; p record;
begin
  foreach t in array array['device_stats', 'page_visits'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all privileges on table public.%I from public, anon, authenticated', t);
    -- Remove all legacy policies on the two telemetry tables only. RLS
    -- therefore denies even if a forgotten column-level grant exists.
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', p.policyname, t);
    end loop;
  end loop;
end
$$;
commit;
