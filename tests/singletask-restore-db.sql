-- Disposable local PostgreSQL ONLY, same guard as generation fixture.
-- psql -X -v ON_ERROR_STOP=1 -d singletask_generation_test -f tests/singletask-restore-db.sql
\set ON_ERROR_STOP on
\ir singletask-generation-db.sql
create table public.app_data_snapshots(
 user_id uuid not null references auth.users(id), key text not null, value jsonb not null,
 snapshot_date date not null, captured_at timestamptz not null, primary key(user_id,key,snapshot_date)
);
alter table public.app_data_snapshots enable row level security;
create policy fixture_snapshot_own on public.app_data_snapshots for select to authenticated using(auth.uid()=user_id);
grant select on public.app_data_snapshots to authenticated;
insert into public.app_data_snapshots values
 ('00000000-0000-4000-8000-000000000001','plans:v1','{"fixture":"historical"}','2026-12-23','2026-12-22T15:05:00Z'),
 ('00000000-0000-4000-8000-000000000001','dailyNotes:v1','{"day":"old note"}','2026-12-23','2026-12-22T15:05:00Z'),
 ('00000000-0000-4000-8000-000000000001','v6','{"day":"2026-12-23","items":[{"running":true,"startedAt":100,"elapsedMs":50}],"sidework":{"running":false},"interrupt":{"running":false},"chore":{"running":false}}','2026-12-23','2026-12-22T15:05:00Z'),
 ('00000000-0000-4000-8000-000000000002','plans:v1','{"fixture":"other historical"}','2026-12-23','2026-12-22T15:05:00Z');
insert into public.app_data values
 ('00000000-0000-4000-8000-000000000001','dailyNotes:v1','{"day":"current note"}',clock_timestamp()),
 ('00000000-0000-4000-8000-000000000001','unknown:v7','{"keep":true}',clock_timestamp());
\ir ../docs/restore-protocol-draft/03-atomic-restore.sql

create function public.fixture_snapshot() returns jsonb language sql security invoker as $$
 select jsonb_agg(jsonb_build_object('key',key,'value',value,'captured_at',captured_at) order by key)
 from public.app_data_snapshots where snapshot_date='2026-12-23'
$$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$
declare v jsonb;
begin
  v:=public.singletask_restore_v2('10000000-0000-4000-8000-000000000001','1','2026-12-23',public.singletask_read_v2()->'rows',public.fixture_snapshot(),true);
  if v->>'status' is distinct from 'blocked' then raise exception 'Disabled restore accepted'; end if;
end $$;
reset role;
update singletask_sync_private.restore_switch set enabled=true where singleton;
-- Inject a fault AFTER another row was written. The statement and receipt
-- must both roll back, not leave a partial restoration or generation bump.
create function public.fixture_fail_restore() returns trigger language plpgsql as $$
begin
  if new.key='plans:v1' then raise exception 'fixture injected failure'; end if;
  return new;
end $$;
create trigger fixture_fail_restore before update on public.app_data for each row execute function public.fixture_fail_restore();
set role authenticated;
do $$
declare before_data jsonb:=public.singletask_read_v2(); s jsonb:=public.fixture_snapshot(); v jsonb;
begin
  v:=public.singletask_restore_v2('10000000-0000-4000-8000-000000000002','1','2026-12-23','[]',s,true);
  if v->>'status' is distinct from 'changed' then raise exception 'Stale comparison accepted'; end if;
  begin
    perform public.singletask_restore_v2('10000000-0000-4000-8000-000000000003','1','2026-12-23',before_data->'rows',s,true);
    raise exception 'Failure fixture did not fire' using errcode='22000';
  exception when raise_exception then
    if sqlerrm <> 'fixture injected failure' then raise; end if;
  end;
  if public.singletask_read_v2() is distinct from before_data then raise exception 'Partial restore committed'; end if;
  if jsonb_array_length(public.singletask_restore_history_v2())<>0 then raise exception 'Failed restore left backup receipt'; end if;
end $$;
reset role;
drop trigger fixture_fail_restore on public.app_data;
set role authenticated;
do $$
declare before_data jsonb:=public.singletask_read_v2(); s jsonb:=public.fixture_snapshot(); v jsonb; after_data jsonb; a jsonb;
begin
  v:=public.singletask_resolve_restore_v2('10000000-0000-4000-8000-000000000004');
  if v->>'status' is distinct from 'cancelled' then raise exception 'Failed to reserve cancellation'; end if;
  v:=public.singletask_restore_v2('10000000-0000-4000-8000-000000000004','1','2026-12-23',before_data->'rows',s,true);
  if v->>'status' is distinct from 'cancelled' then raise exception 'Delayed request executed after cancellation'; end if;
  v:=public.singletask_restore_v2('10000000-0000-4000-8000-000000000005','1','2026-12-23',before_data->'rows',s,true);
  if v->>'status' is distinct from 'restored' or v->>'generation' is distinct from '2' then raise exception 'Restore failed'; end if;
  after_data:=public.singletask_read_v2();
  if not exists(select 1 from jsonb_array_elements(after_data->'rows') x where x->>'key'='plans:v1' and x->'value'='{"fixture":"historical"}'::jsonb) then raise exception 'Wrong restored plan'; end if;
  if not exists(select 1 from jsonb_array_elements(after_data->'rows') x where x->>'key'='unknown:v7' and x->'value'='{"keep":true}'::jsonb) then raise exception 'Unknown key was lost'; end if;
  if not exists(select 1 from jsonb_array_elements(after_data->'rows') x where x->>'key'='v6' and x->'value'->'items'->0->'running'='false'::jsonb and x->'value'->'items'->0->'elapsedMs'='50'::jsonb) then raise exception 'Historical timer not safely stopped'; end if;
  a:=public.singletask_restore_archive_v2('10000000-0000-4000-8000-000000000005');
  if a->'beforeRows' is distinct from before_data->'rows' or a->'sourceRows' is distinct from s then raise exception 'Pre-restore archive mismatch'; end if;
  if public.singletask_resolve_restore_v2('10000000-0000-4000-8000-000000000005')->>'status' is distinct from 'restored' then raise exception 'Lost response status not recovered'; end if;
  v:=public.singletask_restore_v2('10000000-0000-4000-8000-000000000005','1','2026-12-23',before_data->'rows',s,true);
  if v->>'status' is distinct from 'restored' or public.singletask_read_v2() is distinct from after_data then raise exception 'Replay changed data'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$
begin
  if public.singletask_restore_archive_v2('10000000-0000-4000-8000-000000000005') is not null or
     jsonb_array_length(public.singletask_restore_history_v2())<>0 then
    raise exception 'Another account pre-restore archive leaked';
  end if;
end $$;
reset role;
set role anon;
do $$
begin
  begin
    perform public.singletask_restore_history_v2();
    raise exception 'Anonymous restore archive accessible';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'atomic restore fixture passed' as result;
