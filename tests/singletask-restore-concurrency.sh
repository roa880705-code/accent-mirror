#!/usr/bin/env bash
# ONLY after singletask-restore-db.sql on its disposable loopback database.
# Competing independent database sessions, no production endpoint allowed.
set -euo pipefail
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "singletask_generation_test" ]]
db=(psql -X -Atq -v ON_ERROR_STOP=1)
[[ "$("${db[@]}" -c "select generation from singletask_sync_private.account_state where user_id='00000000-0000-4000-8000-000000000001'")" == "2" ]]
[[ "$("${db[@]}" -c "select value->>'fixture' from public.app_data where user_id='00000000-0000-4000-8000-000000000001' and key='plans:v1'")" == historical ]]
old_updated_at="$("${db[@]}" -c "select updated_at from public.app_data where user_id='00000000-0000-4000-8000-000000000001' and key='plans:v1'")"
"${db[@]}" <<'SQL'
insert into public.app_data_snapshots(user_id,key,value,snapshot_date,captured_at)
select user_id,key,case when key='plans:v1' then '{"fixture":"concurrent restore winner"}'::jsonb else value end,
  '2026-12-24'::date,clock_timestamp()
from public.app_data where user_id='00000000-0000-4000-8000-000000000001';
SQL

tmp="$(mktemp -d)"
a_pid= b_pid=
cleanup() {
  if [[ -n "$a_pid" ]]; then kill "$a_pid" 2>/dev/null || true; fi
  if [[ -n "$b_pid" ]]; then kill "$b_pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
# Session A restores while holding its transaction open. All comparison,
# row writes, receipt and generation change are uncommitted during the pause.
PGAPPNAME=singletask-restore-race-a "${db[@]}" >"$tmp/a" 2>&1 <<'SQL' &
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select public.singletask_restore_v2(
  '10000000-0000-4000-8000-000000000006','2','2026-12-24',
  public.singletask_read_v2()->'rows',
  (select jsonb_agg(jsonb_build_object('key',key,'value',value,'captured_at',captured_at) order by key)
     from public.app_data_snapshots where snapshot_date='2026-12-24'),
  true
)->>'status';
select pg_sleep(6);
commit;
SQL
a_pid=$!
# Wait until the RESTORE has executed and A is holding the lock.
sleeping=0
for _ in $(seq 1 100); do
  if [[ "$("${db[@]}" -c "select count(*) from pg_stat_activity where application_name='singletask-restore-race-a' and wait_event='PgSleep'")" == 1 ]]; then
    sleeping=1; break
  fi
  sleep 0.08
done
[[ "$sleeping" == 1 ]] || { cat "$tmp/a"; echo "Restore transaction did not reach pause"; exit 1; }

# Session B has an edit from generation 2, and actually blocks on A's row lock.
PGAPPNAME=singletask-restore-race-b "${db[@]}" -v old_updated_at="$old_updated_at" >"$tmp/b" 2>&1 <<'SQL' &
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
select public.singletask_write_v2('2','plans:v1','{"fixture":"stale device"}', :'old_updated_at'::timestamptz)->>'status';
SQL
b_pid=$!
blocked=0
for _ in $(seq 1 45); do
  if [[ "$("${db[@]}" -c "select count(*) from pg_stat_activity where application_name='singletask-restore-race-b' and wait_event_type='Lock'")" == 1 ]]; then
    blocked=1; break
  fi
  sleep 0.08
done
[[ "$blocked" == 1 ]] || { cat "$tmp/a" "$tmp/b"; echo "Concurrent writer was not observed waiting on database lock"; exit 1; }
wait "$a_pid"; a_pid=
wait "$b_pid"; b_pid=
grep -qx 'restored' "$tmp/a"
grep -qx 'stale-generation' "$tmp/b"
[[ "$("${db[@]}" -c "select generation from singletask_sync_private.account_state where user_id='00000000-0000-4000-8000-000000000001'")" == 3 ]]
[[ "$("${db[@]}" -c "select value->>'fixture' from public.app_data where user_id='00000000-0000-4000-8000-000000000001' and key='plans:v1'")" == 'concurrent restore winner' ]]
echo 'Concurrent restore: old-generation writer observed waiting, then rejected; restored data retained.'

# Receipt pruning removes historical contents, not tombstones used to safely
# resolve a delayed or duplicate request.
"${db[@]}" <<'SQL'
update singletask_sync_private.restore_receipts set created_at=now()-interval '91 days'
 where request_id='10000000-0000-4000-8000-000000000005' and user_id='00000000-0000-4000-8000-000000000001';
do $$
begin
  if singletask_sync_private.prune_restore_archives() <> 1 then raise exception 'Retention pruning failed'; end if;
  if not exists(select 1 from singletask_sync_private.restore_receipts where request_id='10000000-0000-4000-8000-000000000005'
      and user_id='00000000-0000-4000-8000-000000000001' and status='restored' and before_rows is null and source_rows is null) then
    raise exception 'Retention removed receipt or retained archived contents';
  end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$
begin
  if public.singletask_restore_archive_v2('10000000-0000-4000-8000-000000000005') is not null then raise exception 'Expired archive is accessible'; end if;
  if public.singletask_resolve_restore_v2('10000000-0000-4000-8000-000000000005')->>'status' is distinct from 'restored' then raise exception 'Pruned success receipt no longer resolves'; end if;
end $$;
SQL
echo 'Retention: expired archive contents pruned, request receipt preserved.'
