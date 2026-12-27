\set ON_ERROR_STOP on
-- Execute after security_calls.sql on the disposable database.
insert into auth.users(id,raw_user_meta_data) values ('10000000-0000-4000-8000-000000000003','{}');
insert into public.profiles(id,full_name,role) values ('10000000-0000-4000-8000-000000000003','Other synthetic agent','agent');
insert into public.recordings(call_history_id,lead_id,direction,status)
  select id,lead_id,'outgoing','ready' from public.call_history where provider_call_id = 'mock-call-0001';
insert into public.call_campaigns(id,name,status) values ('50000000-0000-4000-8000-000000000001','Local queue test','paused');
insert into public.leads(id,owner_id,name,company,phone) values
  ('30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001',
   'Queue lead','Local test','+919999999993');
select set_config('m1.import_business_id',
  (select id::text from public.business_profiles where company_name = 'Import sample A' limit 1),false);

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',false);
select set_config('request.jwt.claim.role','authenticated',false);
do $$
begin
  if exists (select 1 from public.call_history where provider_call_id = 'mock-call-0001') then
    raise exception 'Other agent call history visible';
  end if;
  if exists (select 1 from public.recordings) then raise exception 'Other agent recording visible'; end if;
  if exists (select 1 from public.business_profiles where company_name = 'Import sample A') then
    raise exception 'Other agent customer profile visible';
  end if;
  begin
    perform public.crm_save_owned_business_profile(
      current_setting('m1.import_business_id')::uuid,
      '{"company_name":"Tampered"}'::jsonb,'[]'::jsonb);
    raise exception 'Other agent profile update was allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.call_queue_items(campaign_id,lead_id)
      values ('50000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000003');
    raise exception 'Direct queue insert was allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.crm_enqueue_eligible_leads('50000000-0000-4000-8000-000000000001',
      array['30000000-0000-4000-8000-000000000003'::uuid]);
    raise exception 'Agent queue admission was allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select public.crm_set_lead_consent('30000000-0000-4000-8000-000000000003',true,false,'Recorded local queue test consent');
update public.leads set contact_start_local = '00:00', contact_end_local = '23:59'
  where id = '30000000-0000-4000-8000-000000000003';
do $$
declare v_result jsonb;
begin
  v_result := public.crm_enqueue_eligible_leads('50000000-0000-4000-8000-000000000001',
    array['30000000-0000-4000-8000-000000000003'::uuid]);
  if (v_result->>'added')::integer <> 1 then raise exception 'Consented queue admission failed: %',v_result; end if;
end $$;
do $$
declare v_business uuid; v_phone uuid; v_count integer;
begin
  v_business := public.crm_save_owned_business_profile(null,
    '{"company_name":"Local owner workflow","city":"Test City"}'::jsonb,
    '[{"phone_raw":"8666666661","phone_normalized":"+918666666661","is_primary":true}]'::jsonb);
  select id into v_phone from public.business_phone_numbers where business_id = v_business;
  perform public.crm_set_business_phone_consent(v_phone,true,false,'Local recorded business consent');
  if not exists (select 1 from public.leads where business_id = v_business
    and owner_id = auth.uid() and consented_to_call) then raise exception 'Business consent was not mirrored to owned lead'; end if;
  select count(*) into v_count from public.business_phone_consent_events where business_phone_id = v_phone;
  if v_count <> 1 then raise exception 'Business consent evidence missing'; end if;
  perform public.crm_archive_owned_business_profile(v_business);
  if not exists (select 1 from public.leads where business_id = v_business and do_not_contact)
    or not exists (select 1 from public.business_profiles where id = v_business and deleted_at is not null) then
    raise exception 'Business archive did not preserve and protect history';
  end if;
end $$;
select set_config('m1.ready_before',(public.crm_smart_list_counts(30)->>'ready_to_call'),false);
select public.crm_set_lead_consent('30000000-0000-4000-8000-000000000003',false,true,'Local customer opt out');
do $$
declare v_result jsonb;
begin
  v_result := public.crm_call_eligibility('+919999999993',now());
  if (v_result->>'eligible')::boolean then raise exception 'Opted out lead was eligible'; end if;
  v_result := public.crm_smart_list_counts(30);
  if (v_result->>'ready_to_call')::integer <> current_setting('m1.ready_before')::integer - 1 then
    raise exception 'Smart list ignored opt out: %',v_result;
  end if;
end $$;
reset role;

set role service_role;
select set_config('request.jwt.claim.role','service_role',false);
do $$
declare v_first uuid; v_second uuid;
begin
  v_first := public.crm_get_or_create_inbound_conversation('vobiz','mock-inbound-0001');
  v_second := public.crm_get_or_create_inbound_conversation('vobiz','mock-inbound-0001');
  if v_first <> v_second then raise exception 'Inbound answer callback duplicated conversation'; end if;
end $$;
reset role;
select 'milestone01 access and queue database checks passed' as result;
