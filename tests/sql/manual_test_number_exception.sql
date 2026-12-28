\set ON_ERROR_STOP on
-- Disposable-database regression. Roll back every synthetic row.
begin;
insert into auth.users(id,raw_user_meta_data) values
  ('51000000-0000-4000-8000-000000000001','{}'),
  ('51000000-0000-4000-8000-000000000002','{}');
insert into public.profiles(id,full_name,role) values
  ('51000000-0000-4000-8000-000000000001','Synthetic exception admin','admin'),
  ('51000000-0000-4000-8000-000000000002','Synthetic exception agent','agent');
insert into public.ai_agents(id,name) values
  ('52000000-0000-4000-8000-000000000001','Synthetic test agent');
insert into public.leads(id,owner_id,name,company,phone,consented_to_call,consented_at,
  consent_source,contact_start_local,contact_end_local) values
  ('53000000-0000-4000-8000-000000000001','51000000-0000-4000-8000-000000000002',
    'Test number','Synthetic','+917992458570',true,now(),'Recorded synthetic consent','00:00','24:00'),
  ('53000000-0000-4000-8000-000000000002','51000000-0000-4000-8000-000000000002',
    'Other number','Synthetic','+919999999994',true,now(),'Recorded synthetic consent','00:00','24:00'),
  ('53000000-0000-4000-8000-000000000003','51000000-0000-4000-8000-000000000002',
    'Free number','Synthetic','+919999999995',true,now(),'Recorded synthetic consent','00:00','24:00');

set role anon;
select set_config('request.jwt.claim.role','anon',true);
do $$ begin
  begin
    perform public.crm_manual_call_eligibility('+917992458570',now());
    raise exception 'Unauthenticated manual eligibility access was allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role service_role;
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_day timestamp := date_trunc('day',now() at time zone 'Asia/Kolkata');
begin
  if not (public.crm_call_eligibility('+917992458570',v_day at time zone 'Asia/Kolkata')->>'eligible')::boolean
    or not (public.crm_call_eligibility('+917992458570',(v_day + interval '23 hours 59 minutes 59 seconds') at time zone 'Asia/Kolkata')->>'eligible')::boolean then
    raise exception 'Existing per-lead 24-hour window failed at a boundary';
  end if;
end $$;
reset role;

insert into public.call_history(lead_id,phone,outcome,started_at,ended_at) values
  ('53000000-0000-4000-8000-000000000001','+917992458570','failed',now()-interval '3 hours',now()-interval '3 hours'+interval '30 seconds'),
  ('53000000-0000-4000-8000-000000000001','+917992458570','failed',now()-interval '2 hours',now()-interval '2 hours'+interval '30 seconds'),
  ('53000000-0000-4000-8000-000000000001','+917992458570','failed',now()-interval '1 hour',now()-interval '1 hour'+interval '30 seconds'),
  ('53000000-0000-4000-8000-000000000002','+919999999994','failed',now()-interval '3 hours',now()-interval '3 hours'+interval '30 seconds'),
  ('53000000-0000-4000-8000-000000000002','+919999999994','failed',now()-interval '2 hours',now()-interval '2 hours'+interval '30 seconds'),
  ('53000000-0000-4000-8000-000000000002','+919999999994','failed',now()-interval '1 hour',now()-interval '1 hour'+interval '30 seconds');

set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','51000000-0000-4000-8000-000000000002',true);
do $$ begin
  begin
    perform public.crm_set_manual_test_call_exception(true,'Agent must not enable this exception');
    raise exception 'Agent changed test-number exception';
  exception when insufficient_privilege then null;
  end;
  if has_table_privilege('authenticated','public.crm_manual_test_call_exception','UPDATE') then
    raise exception 'Authenticated users can update exception directly';
  end if;
end $$;
select set_config('request.jwt.claim.sub','51000000-0000-4000-8000-000000000001',true);
select public.crm_set_manual_test_call_exception(true,'Approved synthetic manual calling only');
reset role;

set role service_role;
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_base jsonb; v_manual jsonb; v_other jsonb;
begin
  v_base := public.crm_call_eligibility('+917992458570',now());
  v_manual := public.crm_manual_call_eligibility('+917992458570',now());
  v_other := public.crm_manual_call_eligibility('+919999999994',now());
  if v_base->>'reason' <> 'daily_attempt_limit'
    or not (v_manual->>'eligible')::boolean or v_manual->>'reason' <> 'manual_test_exception'
    or v_other->>'reason' <> 'daily_attempt_limit' then
    raise exception 'Manual-only or other-number eligibility regression: %, %, %',v_base,v_manual,v_other;
  end if;
end $$;
reset role;

update public.leads set do_not_contact=true where phone='+917992458570';
set role service_role;
select set_config('request.jwt.claim.role','service_role',true);
do $$ begin
  if (public.crm_manual_call_eligibility('+917992458570',now())->>'eligible')::boolean then
    raise exception 'DNC was bypassed';
  end if;
end $$;
reset role;
update public.leads set do_not_contact=false,consented_to_call=false where phone='+917992458570';
set role service_role;
select set_config('request.jwt.claim.role','service_role',true);
do $$ begin
  if (public.crm_manual_call_eligibility('+917992458570',now())->>'eligible')::boolean then
    raise exception 'Consent was bypassed';
  end if;
end $$;
reset role;
update public.leads set consented_to_call=true where phone='+917992458570';

set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','51000000-0000-4000-8000-000000000001',true);
select public.crm_set_manual_test_call_exception(false,'Pause synthetic manual test calling');
do $$ begin
  if public.crm_manual_call_eligibility('+917992458570',now())->>'reason' <> 'daily_attempt_limit' then
    raise exception 'Disabled exception still grants eligibility';
  end if;
end $$;
select public.crm_set_manual_test_call_exception(true,'Resume synthetic manual test calling');
reset role;

set role service_role;
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_admission jsonb;
begin
  v_admission := public.crm_admit_vobiz_call('51000000-0000-4000-8000-000000000001',
    '54000000-0000-4000-8000-000000000001','+917992458570',
    '52000000-0000-4000-8000-000000000001');
  if (v_admission->>'existing')::boolean then raise exception 'Manual call was not admitted'; end if;
  if (select count(*) from public.call_history where phone='+917992458570') <> 4 then
    raise exception 'Existing call history was changed';
  end if;
  if public.crm_manual_call_eligibility('+917992458570',now())->>'reason' <> 'recent_attempt_cooldown' then
    raise exception 'Recent-attempt cooldown was bypassed';
  end if;
  begin
    perform public.crm_admit_vobiz_call('51000000-0000-4000-8000-000000000001',
      '54000000-0000-4000-8000-000000000002','+919999999995',
      '52000000-0000-4000-8000-000000000001');
    raise exception 'Second concurrent call was admitted';
  exception when lock_not_available then null;
  end;
  if (select count(*) from public.crm_manual_test_call_exception_audit
      where phone='+917992458570' and source='admin_rpc') <> 3 then
    raise exception 'Admin changes lack audit entries';
  end if;
end $$;
reset role;
rollback;
select 'manual test-number exception checks passed' as result;
