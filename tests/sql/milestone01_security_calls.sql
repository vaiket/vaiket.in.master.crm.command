\set ON_ERROR_STOP on
-- Run only against a disposable database built with tests/sql/bootstrap.sql.
insert into auth.users(id,raw_user_meta_data) values
  ('10000000-0000-4000-8000-000000000001','{}'),
  ('10000000-0000-4000-8000-000000000002','{}');
insert into public.profiles(id,full_name,role) values
  ('10000000-0000-4000-8000-000000000001','Synthetic admin','admin'),
  ('10000000-0000-4000-8000-000000000002','Synthetic agent','agent');
insert into public.ai_agents(id,name) values ('20000000-0000-4000-8000-000000000001','Test agent');
insert into public.leads(id,owner_id,name,company,phone) values
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','Test one','Local test','+919999999991'),
  ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Test two','Local test','+919999999992');

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
select set_config('request.jwt.claim.role','authenticated',false);
do $$
begin
  begin
    update public.profiles set role = 'admin' where id = auth.uid();
    raise exception 'role escalation was allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.leads set consented_to_call = true, consented_at = now(),
      consent_source = 'forged evidence' where id = '30000000-0000-4000-8000-000000000001';
    raise exception 'direct consent bypass was allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
select public.crm_set_lead_consent('30000000-0000-4000-8000-000000000001',true,false,'Recorded local test consent');
select public.crm_set_lead_consent('30000000-0000-4000-8000-000000000002',true,false,'Recorded local test consent');
do $$
declare v_result jsonb;
begin
  v_result := public.crm_call_eligibility('+919999999991','2026-12-27 04:30:00+00');
  if not (v_result->>'eligible')::boolean then raise exception 'eligible lead blocked: %',v_result; end if;
  v_result := public.crm_call_eligibility('+919999999991','2026-12-27 00:30:00+00');
  if (v_result->>'eligible')::boolean or v_result->>'reason' <> 'outside_contact_hours' then
    raise exception 'contact hours bypass: %',v_result;
  end if;
end $$;

-- Admission needs a test contact time inside the configured hours.
update public.leads set contact_start_local = '00:00', contact_end_local = '23:59'
  where id in ('30000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002');
do $$ begin
  begin
    perform public.crm_admit_vobiz_call('10000000-0000-4000-8000-000000000002',
      '40000000-0000-4000-8000-000000000099','+919999999991',
      '20000000-0000-4000-8000-000000000001');
    raise exception 'Direct call admission was allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
do $$
declare v_first jsonb; v_repeat jsonb;
begin
  v_first := public.crm_admit_vobiz_call('10000000-0000-4000-8000-000000000002',
    '40000000-0000-4000-8000-000000000001',
    '+919999999991','20000000-0000-4000-8000-000000000001');
  v_repeat := public.crm_admit_vobiz_call('10000000-0000-4000-8000-000000000002',
    '40000000-0000-4000-8000-000000000001',
    '+919999999991','20000000-0000-4000-8000-000000000001');
  if (v_first->>'existing')::boolean or not (v_repeat->>'existing')::boolean then
    raise exception 'idempotent admission failed';
  end if;
  begin
    perform public.crm_admit_vobiz_call('10000000-0000-4000-8000-000000000002',
      '40000000-0000-4000-8000-000000000002',
      '+919999999992','20000000-0000-4000-8000-000000000001');
    raise exception 'concurrent admission allowed a second active call';
  exception when lock_not_available then null;
  end;
end $$;
select public.crm_finish_vobiz_start('10000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000001',
  'accepted','mock-call-0001','{}');
reset role;
set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
do $$
declare v_time timestamptz := now() + interval '10 seconds'; v_first jsonb; v_again jsonb;
begin
  v_first := public.crm_record_vobiz_callback('mock-event-1','mock-call-0001',
    'completed',v_time,null,'{"Duration":"30"}');
  v_again := public.crm_record_vobiz_callback('mock-event-1','mock-call-0001',
    'completed',v_time,null,'{"Duration":"30"}');
  if (v_first->>'duplicate')::boolean or not (v_again->>'duplicate')::boolean then
    raise exception 'callback deduplication failed';
  end if;
  perform public.crm_record_vobiz_callback('mock-event-older','mock-call-0001',
    'ringing',v_time - interval '5 seconds',null,'{}');
  perform public.crm_record_vobiz_callback('mock-event-later-failed','mock-call-0001',
    'failed',v_time + interval '5 seconds',null,'{}');
  if (select outcome from public.call_history where provider_call_id = 'mock-call-0001') <> 'completed' then
    raise exception 'out-of-order callback regressed terminal state';
  end if;
end $$;
select public.crm_admit_vobiz_call('10000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003',
  '+919999999992','20000000-0000-4000-8000-000000000001');
reset role;
set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
select public.crm_record_vobiz_callback('mock-event-early','mock-call-0002',
  'completed',now() + interval '10 seconds',null,'{"Duration":"20"}');
select public.crm_finish_vobiz_start('10000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003',
  'accepted','mock-call-0002','{}');
reset role;
set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
select public.crm_reconcile_vobiz_state();
do $$
begin
  if (select outcome from public.call_history where provider_call_id = 'mock-call-0002') <> 'completed' then
    raise exception 'early callback was not reconciled';
  end if;
  if (select count(*) from public.call_events where event_key = 'mock-event-1') <> 1 then
    raise exception 'duplicate event persisted';
  end if;
end $$;
reset role;
select 'milestone01 security and call database checks passed' as result;
