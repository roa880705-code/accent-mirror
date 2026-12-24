\set ON_ERROR_STOP on
do $$
begin
  if current_database() <> 'singletask_generation_test'
     or to_regclass('auth.users') is null
     or to_regnamespace('singletask_usage_private') is not null
     or to_regclass('public.device_stats') is not null
     or to_regclass('public.page_visits') is not null then
    raise exception 'Use the disposable fixture database only';
  end if;
end
$$;
create table public.device_stats(device_id text primary key);
create table public.page_visits(device_id text);
insert into public.device_stats values ('fictional');
insert into public.page_visits values ('fictional');
alter table public.device_stats enable row level security;
alter table public.page_visits enable row level security;
create policy fixture_legacy_device on public.device_stats for all to anon,authenticated using(true) with check(true);
create policy fixture_legacy_visit on public.page_visits for all to anon,authenticated using(true) with check(true);
grant all on public.device_stats, public.page_visits to anon,authenticated;
\ir ../docs/usage-statistics-draft/01-account-aggregates.sql
\ir ../docs/usage-statistics-draft/02-disable-legacy-access.sql

set role anon;
do $$
begin
  begin perform public.singletask_usage_record_v1(true); raise exception 'guest recorded'; exception when insufficient_privilege then null; end;
  begin perform public.singletask_usage_summary_v1(); raise exception 'guest saw summary'; exception when insufficient_privilege then null; end;
  begin perform * from public.device_stats; raise exception 'guest saw legacy records'; exception when insufficient_privilege then null; end;
  begin insert into public.page_visits values ('fake'); raise exception 'guest wrote legacy records'; exception when insufficient_privilege then null; end;
end
$$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$
begin
  if public.singletask_usage_record_v1(true) is distinct from false then raise exception 'default not disabled'; end if;
  if public.singletask_usage_summary_v1() is not null then raise exception 'ordinary user saw summary'; end if;
  begin perform * from singletask_usage_private.daily; raise exception 'raw records exposed'; exception when insufficient_privilege then null; end;
  begin update singletask_usage_private.settings set enabled = true; raise exception 'ordinary user enabled collection'; exception when insufficient_privilege then null; end;
  begin insert into singletask_usage_private.admins values (auth.uid()); raise exception 'ordinary user elevated privileges'; exception when insufficient_privilege then null; end;
  begin perform singletask_usage_private.prune(); raise exception 'ordinary user operated retention'; exception when insufficient_privilege then null; end;
  begin update public.device_stats set device_id = 'fake'; raise exception 'legacy update allowed'; exception when insufficient_privilege then null; end;
  begin delete from public.page_visits; raise exception 'legacy delete allowed'; exception when insufficient_privilege then null; end;
end
$$;
reset role;
update singletask_usage_private.settings set enabled = true;
insert into singletask_usage_private.admins values ('00000000-0000-4000-8000-000000000002');

set role authenticated;
do $$
begin
  if public.singletask_usage_record_v1(false) is distinct from true then raise exception 'visit failed'; end if;
  perform public.singletask_usage_record_v1(false);
  perform public.singletask_usage_record_v1(true);
  perform public.singletask_usage_record_v1(false);
  if public.singletask_usage_record_v1(null) is distinct from false then raise exception 'null accepted'; end if;
  if public.singletask_usage_summary_v1() is not null then raise exception 'ordinary user read admin summary'; end if;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$
begin
  perform public.singletask_usage_record_v1(false);
  if public.singletask_usage_summary_v1() is distinct from '{"today":2,"last7":2,"last30":2,"editedToday":1}'::jsonb then
    raise exception 'aggregate incorrect or duplicate counted';
  end if;
  begin perform * from singletask_usage_private.daily; raise exception 'admin saw raw records'; exception when insufficient_privilege then null; end;
end
$$;
select set_config('request.jwt.claim.sub','',false);
do $$
begin
  if public.singletask_usage_record_v1(true) is distinct from false or public.singletask_usage_summary_v1() is not null then
    raise exception 'missing identity accepted';
  end if;
end
$$;
reset role;
do $$
begin
  if (select count(*) from singletask_usage_private.daily) <> 2
     or (select count(*) from singletask_usage_private.daily where edited) <> 1
     or exists(select 1 from singletask_usage_private.daily where day <> (now() at time zone 'Asia/Tokyo')::date)
     or (select count(*) from public.device_stats) <> 1
     or (select count(*) from public.page_visits) <> 1 then
    raise exception 'unexpected rows, date or legacy data loss';
  end if;
end
$$;
insert into singletask_usage_private.daily values
  ('00000000-0000-4000-8000-000000000001', (now() at time zone 'Asia/Tokyo')::date - 90, false),
  ('00000000-0000-4000-8000-000000000001', (now() at time zone 'Asia/Tokyo')::date - 89, false);
select singletask_usage_private.prune();
do $$
begin
  if (select count(*) from singletask_usage_private.daily) <> 3 then raise exception 'retention boundary incorrect'; end if;
end
$$;
select 'usage authorization and retention fixtures passed' as result;
