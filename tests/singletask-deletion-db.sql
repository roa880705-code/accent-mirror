-- Disposable PostgreSQL fixture ONLY. No live Auth service, production
-- credentials, migration, or deletion RPC. Demonstrates necessary invariants,
-- not a production account deletion implementation.
\set ON_ERROR_STOP on
do $$
begin
  if current_database() <> 'singletask_generation_test'
     or to_regnamespace('singletask_sync_private') is null
     or to_regnamespace('singletask_usage_private') is null
     or to_regclass('public.app_data_snapshots') is null
     or (select count(*) from auth.users) <> 2
     or exists(select 1 from auth.users where id not in
       ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')) then
    raise exception 'Refusing: this test requires the exact disposable fixture';
  end if;
end
$$;

begin;
-- Two fictional accounts, same set of related records.
insert into auth.users values
 ('00000000-0000-4000-8000-000000000003'), ('00000000-0000-4000-8000-000000000004');
insert into public.app_data(user_id,key,value,updated_at)
 select id,'plans:v1',jsonb_build_object('fictional',id),now() from auth.users
 where id in ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');
insert into public.app_data_snapshots(user_id,key,value,snapshot_date,captured_at)
 select id,'plans:v1',jsonb_build_object('fictional',id),current_date,now() from auth.users
 where id in ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');
insert into singletask_sync_private.account_state(user_id) select user_id from public.app_data
 where user_id in ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');
insert into singletask_sync_private.restore_receipts(user_id,request_id,status,before_rows)
 select user_id,'10000000-0000-4000-8000-000000000010','restored','[{"fixture":"archived"}]'::jsonb from public.app_data
 where user_id in ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');
insert into singletask_usage_private.admins(user_id) values ('00000000-0000-4000-8000-000000000003'), ('00000000-0000-4000-8000-000000000004');
insert into singletask_usage_private.daily(user_id,day,edited)
 select user_id,(now() at time zone 'Asia/Tokyo')::date,true from public.app_data
 where user_id in ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');

-- A different ordinary client cannot delete the target account or records.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$
begin
  begin delete from auth.users where id='00000000-0000-4000-8000-000000000003'; raise exception 'client delete permitted'; exception when insufficient_privilege then null; end;
  begin delete from public.app_data where user_id='00000000-0000-4000-8000-000000000003'; raise exception 'client delete permitted'; exception when insufficient_privilege then null; end;
  begin delete from public.app_data_snapshots where user_id='00000000-0000-4000-8000-000000000003'; raise exception 'client snapshot delete permitted'; exception when insufficient_privilege then null; end;
  begin delete from singletask_sync_private.restore_receipts where user_id='00000000-0000-4000-8000-000000000003'; raise exception 'client archive delete permitted'; exception when insufficient_privilege then null; end;
end
$$;
reset role;

-- Mock privileged removal transaction. The fixture's planner and snapshot
-- foreign keys are NO ACTION, and new private tables cascade. Explicitly
-- test rollback on an interrupted operation.
do $$
declare target constant uuid := '00000000-0000-4000-8000-000000000003';
begin
  begin
    delete from public.app_data where user_id=target;
    raise exception 'fictional injected failure';
  exception when raise_exception then
    if sqlerrm <> 'fictional injected failure' then raise; end if;
  end;
  if not exists(select 1 from public.app_data where user_id=target) then raise exception 'partial delete committed'; end if;
  delete from public.app_data_snapshots where user_id=target;
  delete from public.app_data where user_id=target;
  delete from auth.users where id=target;
  if exists(select 1 from auth.users where id=target)
     or exists(select 1 from public.app_data where user_id=target)
     or exists(select 1 from public.app_data_snapshots where user_id=target)
     or exists(select 1 from singletask_sync_private.account_state where user_id=target)
     or exists(select 1 from singletask_sync_private.restore_receipts where user_id=target)
     or exists(select 1 from singletask_usage_private.daily where user_id=target)
     or exists(select 1 from singletask_usage_private.admins where user_id=target) then
    raise exception 'target fixture records remain';
  end if;
end
$$;
-- Existing access tokens may remain valid after real Auth deletion. Model
-- a stale JWT subject; FK-protected routines must not recreate deleted data.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $$
begin
  begin perform public.singletask_read_v2(); raise exception 'stale read accepted'; exception when foreign_key_violation then null; end;
  begin perform public.singletask_write_v2('0','plans:v1','{}'::jsonb,null); raise exception 'stale write accepted'; exception when foreign_key_violation then null; end;
  begin perform public.singletask_usage_record_v1(false); raise exception 'stale usage accepted'; exception when foreign_key_violation then null; end;
  if public.singletask_usage_summary_v1() is not null then raise exception 'stale administrator retained access'; end if;
  if exists(select 1 from public.app_data_snapshots) then raise exception 'deleted snapshot remained readable'; end if;
end
$$;
reset role;
do $$
declare other constant uuid := '00000000-0000-4000-8000-000000000004';
begin
  if not exists(select 1 from auth.users where id=other)
     or not exists(select 1 from public.app_data where user_id=other and value=jsonb_build_object('fictional',other))
     or not exists(select 1 from public.app_data_snapshots where user_id=other and value=jsonb_build_object('fictional',other))
     or not exists(select 1 from singletask_sync_private.account_state where user_id=other)
     or not exists(select 1 from singletask_sync_private.restore_receipts where user_id=other)
     or not exists(select 1 from singletask_usage_private.daily where user_id=other)
     or not exists(select 1 from singletask_usage_private.admins where user_id=other)
     or (select count(*) from public.device_stats) <> 1
     or (select count(*) from public.page_visits) <> 1 then
    raise exception 'unrelated fixture records changed';
  end if;
end
$$;
rollback;
select 'isolated deletion invariants fixture passed' as result;
