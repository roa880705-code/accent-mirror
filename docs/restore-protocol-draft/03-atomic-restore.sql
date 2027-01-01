-- DRAFT ONLY: requires 01, then validated client rollout and 02 cutover.
-- Restoration remains DISABLED after installation. Never enable in production
-- before real database, authorization and multi-device tests and approval.
begin;
create table singletask_sync_private.restore_switch (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into singletask_sync_private.restore_switch values (true,false);
create table singletask_sync_private.restore_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  status text not null check (status in ('cancelled','restored')),
  created_at timestamptz not null default clock_timestamp(),
  snapshot_date date,
  generation_before bigint,
  generation_after bigint,
  restored_keys text[],
  before_rows jsonb,
  source_rows jsonb,
  primary key(user_id,request_id)
);
alter table singletask_sync_private.restore_switch enable row level security;
alter table singletask_sync_private.restore_receipts enable row level security;
revoke all on singletask_sync_private.restore_switch, singletask_sync_private.restore_receipts from public,anon,authenticated;

-- Compare exact values and typed timestamps, not ordering or ISO formatting.
create function singletask_sync_private.canonical_current(p_rows jsonb)
returns jsonb language sql stable security invoker set search_path=''
as $$ select coalesce(jsonb_agg(jsonb_build_object('key',r.key,'value',r.value,'updated_at',r.updated_at) order by r.key),'[]'::jsonb)
from jsonb_to_recordset(p_rows) as r(key text,value jsonb,updated_at timestamptz) $$;
create function singletask_sync_private.canonical_snapshot(p_rows jsonb)
returns jsonb language sql stable security invoker set search_path=''
as $$ select coalesce(jsonb_agg(jsonb_build_object('key',r.key,'value',r.value,'captured_at',r.captured_at) order by r.key),'[]'::jsonb)
from jsonb_to_recordset(p_rows) as r(key text,value jsonb,captured_at timestamptz) $$;

create function singletask_sync_private.restore_keys()
returns text[] language sql immutable security invoker set search_path=''
as $$ select array['v6','history:v1','drafts:v1','plans:v1','someday:v1','dayTitles:v1','dayMarks:v1','briefingMemo:v1','dailyNotes:v1','priorityTasks:v1','timetable:v1','periodSettings:v1','calendarHourRange:v1','thisWeekTasks:v1','displaySettings:v1']::text[] $$;
create function singletask_sync_private.valid_restore_value(k text, v jsonb)
returns boolean language plpgsql immutable security invoker set search_path=''
as $$
begin
  if k='v6' then
    if not coalesce(jsonb_typeof(v)='object' and (v->>'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and jsonb_typeof(v->'items')='array' and jsonb_typeof(v->'sidework')='object'
      and jsonb_typeof(v->'interrupt')='object' and jsonb_typeof(v->'chore')='object',false) then return false; end if;
    return not exists(select 1 from jsonb_array_elements(v->'items') as i(value) where jsonb_typeof(i.value)<>'object');
  elsif k in ('history:v1','someday:v1') then return coalesce(jsonb_typeof(v)='array',false);
  elsif k='dayTitles:v1' then return coalesce(jsonb_typeof(v) in ('array','object'),false);
  elsif k='periodSettings:v1' then return coalesce(jsonb_typeof(v)='object' and jsonb_typeof(v->'periods')='array',false);
  elsif k='calendarHourRange:v1' then
    if not coalesce(jsonb_typeof(v->'startMin')='number' and jsonb_typeof(v->'endMin')='number',false) then return false; end if;
    return (v->>'endMin')::numeric-(v->>'startMin')::numeric>=60;
  else return coalesce(jsonb_typeof(v)='object',false);
  end if;
end $$;

create function singletask_sync_private.has_running_timer(v jsonb)
returns boolean language sql immutable security invoker set search_path=''
as $$
  select coalesce(v->'sidework'->'running'='true'::jsonb,false)
      or coalesce(v->'interrupt'->'running'='true'::jsonb,false)
      or coalesce(v->'chore'->'running'='true'::jsonb,false)
      or exists(select 1 from jsonb_array_elements(
        case when jsonb_typeof(v->'items')='array' then v->'items' else '[]'::jsonb end
      ) as i(value) where i.value->'running'='true'::jsonb)
$$;

-- Do NOT restart a timer from a historical snapshot. Preserve recorded
-- elapsedMs and segments; an open interval is not extrapolated to today.
create function singletask_sync_private.stop_restored_timers(v jsonb)
returns jsonb language plpgsql immutable security invoker set search_path=''
as $$
declare stopped jsonb := jsonb_build_object('running',false,'startedAt',null); items jsonb;
begin
  select coalesce(jsonb_agg(i.value || stopped order by i.ordinality),'[]'::jsonb)
    into items from jsonb_array_elements(v->'items') with ordinality as i(value,ordinality);
  return v || jsonb_build_object('items',items,'sidework',(v->'sidework')||stopped,
    'interrupt',(v->'interrupt')||stopped,'chore',(v->'chore')||stopped);
end $$;

-- Narrow privileged operation. No client-supplied user ID or restore value
-- is used for writes. Both comparisons and all mutations share the same
-- account lock as generation read/write. An exception rolls back EVERYTHING.
create function singletask_sync_private.restore_v2(
  p_request_id uuid,p_generation text,p_snapshot_date date,
  p_expected_current jsonb,p_expected_snapshot jsonb,p_confirmed boolean
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  u uuid:=auth.uid(); g bigint; known text[]:=singletask_sync_private.restore_keys();
  current_rows jsonb; snapshot_rows jsonb; changes text[]; related text[]; r record;
  receipt singletask_sync_private.restore_receipts%rowtype; role_name text;
  result jsonb; next_generation bigint;
begin
  if u is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_request_id is null or p_snapshot_date is null or p_confirmed is distinct from true
      or p_generation is null or jsonb_typeof(p_expected_current) is distinct from 'array'
      or jsonb_typeof(p_expected_snapshot) is distinct from 'array' then
    raise exception 'Invalid restore request' using errcode='22023';
  end if;
  insert into singletask_sync_private.account_state(user_id) values(u) on conflict(user_id) do nothing;
  select s.generation into strict g from singletask_sync_private.account_state s where s.user_id=u for update;
  select * into receipt from singletask_sync_private.restore_receipts x where x.user_id=u and x.request_id=p_request_id;
  if found then
    return jsonb_build_object('requestId',p_request_id,'status',receipt.status,'generation',receipt.generation_after::text);
  end if;
  -- Tombstone first, so even a rejected request cannot execute on a delayed retry.
  insert into singletask_sync_private.restore_receipts(user_id,request_id,status,snapshot_date,generation_before)
    values(u,p_request_id,'cancelled',p_snapshot_date,g);
  result:=jsonb_build_object('requestId',p_request_id);
  if not coalesce((select enabled from singletask_sync_private.restore_switch where singleton),false) then
    return result||jsonb_build_object('status','blocked');
  end if;
  foreach role_name in array array['anon','authenticated'] loop
    if has_table_privilege(role_name,'public.app_data','INSERT') or has_table_privilege(role_name,'public.app_data','UPDATE')
      or has_table_privilege(role_name,'public.app_data','DELETE') or has_table_privilege(role_name,'public.app_data','TRUNCATE')
      or has_any_column_privilege(role_name,'public.app_data','INSERT') or has_any_column_privilege(role_name,'public.app_data','UPDATE') then
      return result||jsonb_build_object('status','blocked');
    end if;
  end loop;
  if g::text is distinct from p_generation then return result||jsonb_build_object('status','changed'); end if;

  select coalesce(jsonb_agg(jsonb_build_object('key',d.key,'value',d.value,'updated_at',d.updated_at) order by d.key),'[]'::jsonb)
    into current_rows from public.app_data d where d.user_id=u;
  select coalesce(jsonb_agg(jsonb_build_object('key',d.key,'value',d.value,'captured_at',d.captured_at) order by d.key),'[]'::jsonb)
    into snapshot_rows from public.app_data_snapshots d where d.user_id=u and d.snapshot_date=p_snapshot_date;
  if jsonb_array_length(snapshot_rows)=0 or
      (select count(distinct x->>'key') from jsonb_array_elements(snapshot_rows) x) <> jsonb_array_length(snapshot_rows) or
      current_rows is distinct from singletask_sync_private.canonical_current(p_expected_current) or
      snapshot_rows is distinct from singletask_sync_private.canonical_snapshot(p_expected_snapshot) then
    return result||jsonb_build_object('status','changed');
  end if;
  if exists(select 1 from jsonb_array_elements(snapshot_rows) x where x->>'key'=any(known)
            and not singletask_sync_private.valid_restore_value(x->>'key',x->'value')) then
    return result||jsonb_build_object('status','invalid');
  end if;
  if exists(select 1 from jsonb_array_elements(current_rows) x where x->>'key'='v6'
      and (not singletask_sync_private.valid_restore_value('v6',x->'value') or singletask_sync_private.has_running_timer(x->'value'))) then
    return result||jsonb_build_object('status','active-timer');
  end if;

  select coalesce(array_agg(x->>'key' order by x->>'key'),array[]::text[]) into changes
    from jsonb_array_elements(snapshot_rows) x
    where x->>'key'=any(known) and not exists(
      select 1 from jsonb_array_elements(current_rows) y where y->>'key'=x->>'key' and y->'value'=x->'value');
  if cardinality(changes)=0 then return result||jsonb_build_object('status','no-changes'); end if;
  foreach related slice 1 in array array[
    ['v6','history:v1','drafts:v1','plans:v1','someday:v1','priorityTasks:v1','thisWeekTasks:v1'],
    ['timetable:v1','periodSettings:v1',null,null,null,null,null]
  ]::text[] loop
    if changes && related and exists(select 1 from jsonb_array_elements(current_rows) y where y->>'key'=any(related)
      and not exists(select 1 from jsonb_array_elements(snapshot_rows) x where x->>'key'=y->>'key')) then
      return result||jsonb_build_object('status','invalid');
    end if;
  end loop;

  -- The entire pre-restore cloud copy AND original snapshot are retained.
  -- They are set in the same transaction as every changed row and generation.
  -- Any failure, including an overflow, constraint, or backup write, rolls back.
  update singletask_sync_private.restore_receipts
    set before_rows=current_rows,source_rows=snapshot_rows,restored_keys=changes
    where user_id=u and request_id=p_request_id;
  for r in select x->>'key' as key, x->'value' as value from jsonb_array_elements(snapshot_rows) x where x->>'key'=any(changes)
  loop
    insert into public.app_data as d(user_id,key,value,updated_at)
    values(u,r.key,case when r.key='v6' then singletask_sync_private.stop_restored_timers(r.value) else r.value end,clock_timestamp())
    on conflict(user_id,key) do update set value=excluded.value, updated_at=greatest(clock_timestamp(),d.updated_at+interval '1 millisecond');
  end loop;
  update singletask_sync_private.account_state set generation=g+1 where user_id=u returning generation into next_generation;
  update singletask_sync_private.restore_receipts set status='restored',generation_after=next_generation
    where user_id=u and request_id=p_request_id;
  return result||jsonb_build_object('status','restored','generation',next_generation::text);
end $$;

-- An explicit status/cancel operation never restores data. Under the same
-- account lock it confirms success, or reserves a cancellation tombstone.
-- Even if the original HTTP request arrives later, it cannot execute.
create function singletask_sync_private.resolve_restore_v2(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare u uuid:=auth.uid(); receipt singletask_sync_private.restore_receipts%rowtype;
begin
  if u is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_request_id is null then raise exception 'Request required' using errcode='22023'; end if;
  insert into singletask_sync_private.account_state(user_id) values(u) on conflict(user_id) do nothing;
  perform 1 from singletask_sync_private.account_state where user_id=u for update;
  insert into singletask_sync_private.restore_receipts(user_id,request_id,status) values(u,p_request_id,'cancelled')
    on conflict(user_id,request_id) do nothing;
  select * into strict receipt from singletask_sync_private.restore_receipts where user_id=u and request_id=p_request_id;
  return jsonb_build_object('requestId',p_request_id,'status',receipt.status,'generation',receipt.generation_after::text);
end $$;

create function singletask_sync_private.restore_history_v2()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare u uuid:=auth.uid(); result jsonb;
begin
  if u is null then raise exception 'Authentication required' using errcode='28000'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('requestId',r.request_id,'snapshotDate',r.snapshot_date,'createdAt',r.created_at,'restoredKeys',r.restored_keys) order by r.created_at desc),'[]'::jsonb)
    into result from singletask_sync_private.restore_receipts r
    where r.user_id=u and r.status='restored' and r.before_rows is not null and r.created_at >= now()-interval '90 days';
  return result;
end $$;
create function singletask_sync_private.restore_archive_v2(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare u uuid:=auth.uid(); result jsonb;
begin
  if u is null then raise exception 'Authentication required' using errcode='28000'; end if;
  select jsonb_build_object('format','schedule-for-singletask-recovery','version',1,'source','pre-restore-cloud',
    'accountId',u,'requestId',r.request_id,'snapshotDate',r.snapshot_date,'createdAt',r.created_at,
    'beforeRows',r.before_rows,'sourceRows',r.source_rows,'restoredKeys',r.restored_keys)
    into result from singletask_sync_private.restore_receipts r
    where r.user_id=u and r.request_id=p_request_id and r.status='restored' and r.before_rows is not null and r.created_at >= now()-interval '90 days';
  return result;
end $$;

-- Owner-only retention job body; schedule separately AFTER verification.
-- Retain small request tombstones indefinitely to reject lost/delayed replay.
create function singletask_sync_private.prune_restore_archives()
returns bigint language plpgsql security invoker set search_path=''
as $$
declare n bigint;
begin
  update singletask_sync_private.restore_receipts set before_rows=null,source_rows=null
    where created_at<now()-interval '90 days' and (before_rows is not null or source_rows is not null);
  get diagnostics n=row_count;
  return n;
end $$;

-- Private helpers aren't directly callable by API roles. Only the four
-- narrow authenticated entry points get grants and public invoker wrappers.
revoke all on all functions in schema singletask_sync_private from public,anon,authenticated;
grant execute on function singletask_sync_private.read_v2(),singletask_sync_private.write_v2(text,text,jsonb,timestamptz),
  singletask_sync_private.restore_v2(uuid,text,date,jsonb,jsonb,boolean),
  singletask_sync_private.resolve_restore_v2(uuid),singletask_sync_private.restore_history_v2(),
  singletask_sync_private.restore_archive_v2(uuid) to authenticated;
create function public.singletask_restore_v2(p_request_id uuid,p_generation text,p_snapshot_date date,p_expected_current jsonb,p_expected_snapshot jsonb,p_confirmed boolean)
returns jsonb language sql security invoker set search_path='' as $$
  select singletask_sync_private.restore_v2(p_request_id,p_generation,p_snapshot_date,p_expected_current,p_expected_snapshot,p_confirmed)
$$;
create function public.singletask_resolve_restore_v2(p_request_id uuid)
returns jsonb language sql security invoker set search_path='' as $$ select singletask_sync_private.resolve_restore_v2(p_request_id) $$;
create function public.singletask_restore_history_v2()
returns jsonb language sql security invoker set search_path='' as $$ select singletask_sync_private.restore_history_v2() $$;
create function public.singletask_restore_archive_v2(p_request_id uuid)
returns jsonb language sql security invoker set search_path='' as $$ select singletask_sync_private.restore_archive_v2(p_request_id) $$;
revoke all on function public.singletask_restore_v2(uuid,text,date,jsonb,jsonb,boolean),
  public.singletask_resolve_restore_v2(uuid),public.singletask_restore_history_v2(),public.singletask_restore_archive_v2(uuid)
  from public,anon,authenticated;
grant execute on function public.singletask_restore_v2(uuid,text,date,jsonb,jsonb,boolean),
  public.singletask_resolve_restore_v2(uuid),public.singletask_restore_history_v2(),public.singletask_restore_archive_v2(uuid)
  to authenticated;
commit;
