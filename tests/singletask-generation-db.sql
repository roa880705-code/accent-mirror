-- Integration fixture, ONLY for a fresh, disposable local PostgreSQL instance.
-- psql -X -v ON_ERROR_STOP=1 -d singletask_generation_test -f tests/singletask-generation-db.sql
-- No production credentials, connection, or real accounts.
\set ON_ERROR_STOP on
do $$
begin
  if current_database() <> 'singletask_generation_test'
     or to_regnamespace('auth') is not null
     or to_regclass('public.app_data') is not null
     or exists (select 1 from pg_roles where rolname in ('anon','authenticated')) then
    raise exception 'Refusing to run: use a fresh disposable test-only PostgreSQL instance';
  end if;
end
$$;
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
insert into auth.users values ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
create table public.app_data(
  user_id uuid not null references auth.users(id), key text not null,
  value jsonb not null, updated_at timestamptz not null, primary key(user_id,key)
);
alter table public.app_data enable row level security;
create policy fixture_own on public.app_data for all to authenticated
  using (auth.uid() = user_id) with check(auth.uid() = user_id);
grant select, insert, update, delete, truncate, trigger on public.app_data to anon, authenticated;
\ir ../docs/restore-protocol-draft/01-generation-rpc.sql

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$
declare v jsonb; t timestamptz;
begin
  v := public.singletask_read_v2();
  if v is distinct from '{"generation":"0","rows":[]}'::jsonb then raise exception 'Initial read failed'; end if;
  v := public.singletask_write_v2('0','plans:v1','{"fixture":"before"}',null);
  if v->>'status' is distinct from 'written' then raise exception 'Initial write failed'; end if;
  v := public.singletask_read_v2();
  t := (v->'rows'->0->>'updated_at')::timestamptz;
  v := public.singletask_write_v2('0','plans:v1','{"fixture":"new"}',t);
  if v->>'status' is distinct from 'written' then raise exception 'Conditional write failed'; end if;
  v := public.singletask_write_v2('0','plans:v1','{"fixture":"stale row"}',t);
  if v->>'status' is distinct from 'conflict' then raise exception 'Stale row not rejected'; end if;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$
declare v jsonb;
begin
  v := public.singletask_read_v2();
  if v is distinct from '{"generation":"0","rows":[]}'::jsonb then raise exception 'Other account leaked'; end if;
  v := public.singletask_write_v2('0','plans:v1','{"fixture":"other account"}',null);
  if v->>'status' is distinct from 'written' then raise exception 'Second account write failed'; end if;
  begin
    update singletask_sync_private.account_state set generation=9;
    raise exception 'Direct metadata update unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
end
$$;
-- Authenticated identity is required even if the request role is authenticated.
select set_config('request.jwt.claim.sub','',false);
do $$
begin
  begin
    perform public.singletask_read_v2();
    raise exception 'Missing identity unexpectedly accepted';
  exception when invalid_authorization_specification then null;
  end;
end
$$;
reset role;

\ir ../docs/restore-protocol-draft/02-cutover.sql

-- Simulate JUST the future privileged restore's lock/replace/bump operation,
-- without implementing a public restoration endpoint.
begin;
select generation from singletask_sync_private.account_state
  where user_id='00000000-0000-4000-8000-000000000001' for update;
update public.app_data set value='{"fixture":"restored"}', updated_at=clock_timestamp()
  where user_id='00000000-0000-4000-8000-000000000001' and key='plans:v1';
update singletask_sync_private.account_state set generation=generation+1
  where user_id='00000000-0000-4000-8000-000000000001';
commit;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$
declare v jsonb; t timestamptz;
begin
  v := public.singletask_read_v2();
  if v->>'generation' is distinct from '1' or v->'rows'->0->'value' is distinct from '{"fixture":"restored"}'::jsonb then
    raise exception 'Restored generation read failed';
  end if;
  t := (v->'rows'->0->>'updated_at')::timestamptz;
  v := public.singletask_write_v2('0','plans:v1','{"fixture":"old client"}',t);
  if v is distinct from '{"status":"stale-generation","generation":"1"}'::jsonb then
    raise exception 'Stale generation not rejected even with latest row version';
  end if;
  -- Existing old clients must not bypass the new RPC.
  begin
    update public.app_data set value='{"fixture":"legacy"}' where key='plans:v1';
    raise exception 'Legacy direct write unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
  v := public.singletask_read_v2();
  if v->'rows'->0->'value' is distinct from '{"fixture":"restored"}'::jsonb then raise exception 'Restored value changed'; end if;
  v := public.singletask_write_v2('1','plans:v1','{"fixture":"new generation edit"}',t);
  if v->>'status' is distinct from 'written' then raise exception 'New generation write failed'; end if;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$
declare v jsonb;
begin
  v := public.singletask_read_v2();
  if v->>'generation' is distinct from '0' or v->'rows'->0->'value' is distinct from '{"fixture":"other account"}'::jsonb then
    raise exception 'Account isolation failed';
  end if;
end
$$;
reset role;
set role anon;
select set_config('request.jwt.claim.sub','',false);
do $$
begin
  begin
    perform public.singletask_read_v2();
    raise exception 'Anonymous RPC unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;
select 'generation fixture passed' as result;
