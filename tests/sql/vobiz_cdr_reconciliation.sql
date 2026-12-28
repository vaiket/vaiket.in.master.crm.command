\set ON_ERROR_STOP on
-- Run only against the disposable database used by scripts/run-db-smoke.mjs.
insert into auth.users(id,raw_user_meta_data) values ('10000000-0000-4000-8000-000000000002','{}') on conflict do nothing;
insert into public.profiles(id,full_name,role) values ('10000000-0000-4000-8000-000000000002','Synthetic CDR actor','agent') on conflict do nothing;
insert into public.ai_agents(id,name) values ('20000000-0000-4000-8000-000000000001','Synthetic CDR agent') on conflict do nothing;
insert into public.leads(id,owner_id,name,company,phone) values
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','Synthetic CDR lead','Synthetic','+919999999991') on conflict do nothing;
set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
do $$
declare
  v_conversation uuid;
  v_history uuid;
  v_result jsonb;
  v_ended timestamptz := now() - interval '10 seconds';
begin
  insert into public.conversations(lead_id,ai_agent_id,channel,status,last_message_at)
    values ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','call','open',now())
    returning id into v_conversation;
  insert into public.call_history(lead_id,phone,outcome,started_at,provider_call_id)
    values ('30000000-0000-4000-8000-000000000001','+919999999991','initiated',now() - interval '30 seconds','mock-cdr-0001')
    returning id into v_history;
  insert into public.call_attempts(request_id,call_history_id,conversation_id,created_by,state,provider_call_id)
    values ('40000000-0000-4000-8000-000000000004',v_history,v_conversation,
      '10000000-0000-4000-8000-000000000002','accepted','mock-cdr-0001');

  v_result := public.crm_finalize_vobiz_cdr('unknown-call',v_ended,20,5,'completed');
  if (v_result->>'closed')::boolean then raise exception 'unmatched call was closed'; end if;
  v_result := public.crm_finalize_vobiz_cdr('mock-cdr-0001',v_ended,20,5,'completed');
  if not (v_result->>'closed')::boolean then raise exception 'matching terminal CDR did not close call'; end if;
  v_result := public.crm_finalize_vobiz_cdr('mock-cdr-0001',v_ended,20,5,'completed');
  if (v_result->>'closed')::boolean then raise exception 'duplicate CDR closed call twice'; end if;
  if (select outcome from public.call_history where id = v_history) <> 'completed'
    or (select ended_at from public.call_history where id = v_history) is null
    or (select state from public.call_attempts where call_history_id = v_history) <> 'completed'
    or (select status from public.conversations where id = v_conversation) <> 'closed'
    or (select count(*) from public.call_events where event_key = 'vobiz:cdr:mock-cdr-0001') <> 1 then
    raise exception 'CDR reconciliation did not persist one terminal lifecycle';
  end if;
  perform public.crm_record_vobiz_callback('late-ringing-0001','mock-cdr-0001',
    'ringing',now(),null,'{}'::jsonb);
  if (select outcome from public.call_history where id = v_history) <> 'completed' then
    raise exception 'late callback reopened terminal CDR';
  end if;
  insert into public.conversations(lead_id,ai_agent_id,channel,status,last_message_at)
    values ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','call','open',now())
    returning id into v_conversation;
  insert into public.call_history(lead_id,phone,outcome,started_at,provider_call_id)
    values ('30000000-0000-4000-8000-000000000001','+919999999991','initiated',now() - interval '30 seconds','mock-cdr-failed')
    returning id into v_history;
  insert into public.call_attempts(request_id,call_history_id,conversation_id,created_by,state,provider_call_id)
    values ('40000000-0000-4000-8000-000000000005',v_history,v_conversation,
      '10000000-0000-4000-8000-000000000002','accepted','mock-cdr-failed');
  v_result := public.crm_finalize_vobiz_cdr('mock-cdr-failed',v_ended,20,0,'failed');
  if not (v_result->>'closed')::boolean or (select outcome from public.call_history where id = v_history) <> 'failed'
    or (select state from public.call_attempts where call_history_id = v_history) <> 'completed'
    or (select status from public.conversations where id = v_conversation) <> 'closed' then
    raise exception 'failed CDR did not retain failed terminal outcome';
  end if;
end $$;
reset role;
