begin;

insert into public.ai_agents(id,name,max_call_duration_seconds)
  values('55000000-0000-4000-8000-000000000001','Synthetic four-hour voice agent',14400);
set local role service_role;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare
  v_expected jsonb;
  v_manual jsonb;
begin
  if public.crm_ai_is_track_only_number('+919999999994') then
    raise exception 'A regular manual destination has track-only budget mode';
  end if;
  if to_regprocedure('public.crm_set_manual_test_call_exception(boolean,text)') is null then
    raise exception 'Dedicated manual test-number exception controls were removed';
  end if;
  if exists(select 1 from public.ai_agents where max_call_duration_seconds > 14400) then
    raise exception 'An AI agent exceeds Vobiz outbound duration';
  end if;
  if not exists(select 1 from public.ai_agents
      where id='55000000-0000-4000-8000-000000000001' and max_call_duration_seconds=14400) then
    raise exception 'The database rejected Vobiz four-hour outbound duration';
  end if;
  if not exists(select 1 from public.ai_agents
      where id='55000000-0000-4000-8000-000000000002' and max_call_duration_seconds=14400) then
    raise exception 'An existing agent retains the prior 900-second default limit';
  end if;
  if (select pg_get_expr(d.adbin,d.adrelid)::integer from pg_attrdef d
      join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
      where d.adrelid='public.ai_agents'::regclass and a.attname='max_call_duration_seconds') <> 14400 then
    raise exception 'The AI agent duration default is not four hours';
  end if;
  if not exists(select 1 from pg_constraint
      where conrelid='public.ai_agents'::regclass
        and conname='ai_agents_max_call_duration_seconds_check'
        and pg_get_constraintdef(oid) like '%14400%') then
    raise exception 'The AI agent duration constraint does not allow Vobiz outbound duration';
  end if;
  v_expected := public.crm_call_eligibility('+917992458570',now());
  v_manual := public.crm_manual_call_eligibility('+917992458570',now());
  if v_manual is distinct from v_expected then
    raise exception 'Manual call eligibility differs from the normal CRM contact policy';
  end if;
end $$;

rollback;
