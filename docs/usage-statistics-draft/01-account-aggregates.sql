-- DRAFT ONLY. Test in a disposable database before separately authorized
-- installation. No existing planner tables or history are modified.
begin;
create schema singletask_usage_private;
revoke all on schema singletask_usage_private from public, anon, authenticated;
grant usage on schema singletask_usage_private to authenticated;

create table singletask_usage_private.settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into singletask_usage_private.settings default values;
create table singletask_usage_private.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table singletask_usage_private.daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  edited boolean not null default false,
  primary key (user_id, day)
);
create index singletask_usage_daily_day_idx on singletask_usage_private.daily(day);
alter table singletask_usage_private.settings enable row level security;
alter table singletask_usage_private.admins enable row level security;
alter table singletask_usage_private.daily enable row level security;
revoke all on all tables in schema singletask_usage_private from public, anon, authenticated;

-- Identity and date come exclusively from the verified request and server.
-- The primary key and monotone flag bound contributions to one row per
-- account per day, even with repeated requests from multiple devices.
create function singletask_usage_private.record(p_edited boolean)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare u uuid := auth.uid();
begin
  if u is null or p_edited is null or not exists (
    select 1 from singletask_usage_private.settings where singleton and enabled
  ) then return false; end if;
  insert into singletask_usage_private.daily as d(user_id, day, edited)
    values (u, (now() at time zone 'Asia/Tokyo')::date, p_edited)
    on conflict (user_id, day) do update set edited = d.edited or excluded.edited
    where excluded.edited and not d.edited;
  return true;
end
$$;

create function singletask_usage_private.summary()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare u uuid := auth.uid(); today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if u is null or not exists (select 1 from singletask_usage_private.admins where user_id = u)
    then return null; end if;
  return (
    select jsonb_build_object(
      'today', count(distinct user_id) filter (where day = today),
      'last7', count(distinct user_id) filter (where day >= today - 6),
      'last30', count(distinct user_id),
      'editedToday', count(distinct user_id) filter (where day = today and edited)
    )
    from singletask_usage_private.daily where day between today - 29 and today
  );
end
$$;

-- Owner-only maintenance; schedule and verify daily pruning before enabling
-- collection. The current day plus the preceding 89 days are retained.
create function singletask_usage_private.prune()
returns void language sql security invoker set search_path = ''
as $$
  delete from singletask_usage_private.daily
  where day < (now() at time zone 'Asia/Tokyo')::date - 89;
$$;
revoke all on all functions in schema singletask_usage_private from public, anon, authenticated;
grant execute on function singletask_usage_private.record(boolean),
  singletask_usage_private.summary() to authenticated;

-- Public API wrappers run with caller rights; privileged functions live
-- outside the exposed API schema and check auth.uid() themselves.
create function public.singletask_usage_record_v1(p_edited boolean)
returns boolean language sql security invoker set search_path = ''
as $$ select singletask_usage_private.record(p_edited); $$;
create function public.singletask_usage_summary_v1()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select singletask_usage_private.summary(); $$;
revoke all on function public.singletask_usage_record_v1(boolean),
  public.singletask_usage_summary_v1() from public, anon, authenticated;
grant execute on function public.singletask_usage_record_v1(boolean),
  public.singletask_usage_summary_v1() to authenticated;
commit;
