-- Keep normal CRM eligibility and budget reservations for every eligible
-- destination, while preserving the separately audited manual test-number
-- exception. Extend call duration to Vobiz's four-hour outbound limit.
do $preflight$
begin
  if (select md5(prosrc) from pg_proc
      where oid='public.crm_call_eligibility(text,timestamptz)'::regprocedure)
      is distinct from 'dd3554a547931d766d921f2c049169fd'
    or (select md5(prosrc) from pg_proc
      where oid='public.crm_manual_call_eligibility(text,timestamptz)'::regprocedure)
      is distinct from '590c6445e1104fdb6bb5655989c5193d'
    or (select md5(prosrc) from pg_proc
      where oid='public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure)
      is distinct from '524b9f90278468ffee5cd96fdfcfc4af'
    or (select md5(prosrc) from pg_proc
      where oid='public.crm_ai_is_track_only_number(text)'::regprocedure)
      is distinct from 'a3bffbd6a4c4eecdd9d3b266c18bb75c'
    or (select md5(prosrc) from pg_proc
      where oid='public.crm_reserve_ai_budget_for_call(uuid,uuid,uuid,text,text,text,numeric,integer)'::regprocedure)
      is distinct from '343aaa0eca0bbfecf23c782113c5b6ee' then
    raise exception 'Review live call eligibility, admission, and budget functions before this migration';
  end if;
  if to_regclass('public.crm_manual_test_call_exception') is null
    or to_regclass('public.crm_manual_test_call_exception_audit') is null
    or to_regclass('public.ai_budget_reservations') is null then
    raise exception 'Test exception audit or AI budget schema is missing';
  end if;
end $preflight$;

-- Recording is now incrementally spooled and streamed, so its former
-- fifteen-minute memory ceiling no longer constrains call duration.
alter table public.ai_agents
  drop constraint if exists ai_agents_max_call_duration_seconds_check;
alter table public.ai_agents
  add constraint ai_agents_max_call_duration_seconds_check
  check (max_call_duration_seconds between 30 and 14400);
alter table public.ai_agents
  alter column max_call_duration_seconds set default 14400;
update public.ai_agents set max_call_duration_seconds=14400
  where max_call_duration_seconds=900;
