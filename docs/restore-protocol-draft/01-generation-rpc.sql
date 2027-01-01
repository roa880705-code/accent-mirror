-- DRAFT ONLY. Not a migration. Run ONLY in a disposable database first.
-- Requires existing public.app_data(user_id uuid, key text, value jsonb,
-- updated_at timestamptz), unique(user_id,key), and Supabase auth.uid().
-- This phase does NOT revoke existing writes or enable restoration.
begin;

create schema singletask_sync_private;
revoke all on schema singletask_sync_private from public, anon, authenticated;
grant usage on schema singletask_sync_private to authenticated;

create table singletask_sync_private.account_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  generation bigint not null default 0 check (generation >= 0)
);
alter table singletask_sync_private.account_state enable row level security;
revoke all on singletask_sync_private.account_state from public, anon, authenticated;

-- These narrow SECURITY DEFINER routines live outside the exposed schema.
-- They derive identity from the authenticated request; no user_id argument.
-- Public wrappers below are SECURITY INVOKER. Audit ownership and grants
-- before installation; no API role gets table access to account_state.
create function singletask_sync_private.read_v2()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_generation bigint;
  v_rows jsonb;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  insert into singletask_sync_private.account_state(user_id) values (v_uid)
    on conflict (user_id) do nothing;
  select s.generation into strict v_generation
    from singletask_sync_private.account_state s where s.user_id = v_uid for update;
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', d.key, 'value', d.value, 'updated_at', d.updated_at) order by d.key), '[]'::jsonb)
    into v_rows from public.app_data d where d.user_id = v_uid;
  -- Generation and full rows are serialized under the same account lock.
  return jsonb_build_object('generation', v_generation::text, 'rows', v_rows);
end;
$$;

create function singletask_sync_private.write_v2(
  p_generation text, p_key text, p_value jsonb, p_expected_updated_at timestamptz
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_generation bigint;
  v_updated_at timestamptz;
  v_exists boolean;
  v_count integer;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_generation is null or p_generation !~ '^(0|[1-9][0-9]{0,18})$' or
     p_key is null or p_key not in (
       'v6','history:v1','drafts:v1','plans:v1','someday:v1','dayTitles:v1','dayMarks:v1',
       'briefingMemo:v1','dailyNotes:v1','priorityTasks:v1','timetable:v1',
       'periodSettings:v1','calendarHourRange:v1','thisWeekTasks:v1','displaySettings:v1'
     ) or p_value is null or jsonb_typeof(p_value) not in ('array','object') then
    raise exception 'Invalid sync request' using errcode = '22023';
  end if;
  insert into singletask_sync_private.account_state(user_id) values (v_uid)
    on conflict (user_id) do nothing;
  -- Restore MUST hold this identical lock before checking its comparison,
  -- saving the pre-restore copy, replacing rows and advancing generation.
  select s.generation into strict v_generation
    from singletask_sync_private.account_state s where s.user_id = v_uid for update;
  if p_generation <> v_generation::text then
    return jsonb_build_object('status','stale-generation','generation',v_generation::text);
  end if;

  select d.updated_at into v_updated_at from public.app_data d
    where d.user_id = v_uid and d.key = p_key;
  v_exists := found;
  if v_exists then
    if p_expected_updated_at is distinct from v_updated_at then
      return jsonb_build_object('status','conflict','generation',v_generation::text);
    end if;
    -- Server-assigned monotonically increasing row version, even for two
    -- very fast writes. A legacy writer could still race during phase 1;
    -- retain the version condition until that access is fully removed.
    update public.app_data d set value = p_value,
      updated_at = greatest(clock_timestamp(), v_updated_at + interval '1 millisecond')
      where d.user_id = v_uid and d.key = p_key and d.updated_at = v_updated_at;
  else
    if p_expected_updated_at is not null then
      return jsonb_build_object('status','conflict','generation',v_generation::text);
    end if;
    insert into public.app_data(user_id,key,value,updated_at)
      values (v_uid,p_key,p_value,clock_timestamp())
      on conflict (user_id,key) do nothing;
  end if;
  get diagnostics v_count = row_count;
  if v_count <> 1 then
    return jsonb_build_object('status','conflict','generation',v_generation::text);
  end if;
  return jsonb_build_object('status','written','generation',v_generation::text);
end;
$$;

revoke all on function singletask_sync_private.read_v2() from public, anon, authenticated;
revoke all on function singletask_sync_private.write_v2(text,text,jsonb,timestamptz) from public, anon, authenticated;
grant execute on function singletask_sync_private.read_v2() to authenticated;
grant execute on function singletask_sync_private.write_v2(text,text,jsonb,timestamptz) to authenticated;

create function public.singletask_read_v2()
returns jsonb language sql security invoker set search_path = ''
as $$ select singletask_sync_private.read_v2() $$;
create function public.singletask_write_v2(
  p_generation text, p_key text, p_value jsonb, p_expected_updated_at timestamptz
)
returns jsonb language sql security invoker set search_path = ''
as $$ select singletask_sync_private.write_v2(p_generation,p_key,p_value,p_expected_updated_at) $$;
revoke all on function public.singletask_read_v2() from public, anon, authenticated;
revoke all on function public.singletask_write_v2(text,text,jsonb,timestamptz) from public, anon, authenticated;
grant execute on function public.singletask_read_v2() to authenticated;
grant execute on function public.singletask_write_v2(text,text,jsonb,timestamptz) to authenticated;
commit;
