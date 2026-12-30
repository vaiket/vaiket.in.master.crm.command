\set ON_ERROR_STOP on
-- Synthetic regression for linking an owned standalone lead without replacing
-- its primary key, ownership, consent audit, call history, or recording rows.
begin;

insert into auth.users(id,raw_user_meta_data) values
  ('92000000-0000-4000-8000-000000000001','{}'),
  ('92000000-0000-4000-8000-000000000002','{}'),
  ('92000000-0000-4000-8000-000000000003','{}');
insert into public.profiles(id,full_name,role) values
  ('92000000-0000-4000-8000-000000000001','SYNTH linking owner','agent'),
  ('92000000-0000-4000-8000-000000000002','SYNTH other agent','agent'),
  ('92000000-0000-4000-8000-000000000003','SYNTH linking manager','manager');

insert into public.leads(owner_id,name,company,phone,source,consented_to_call,consented_at,
  consent_source,do_not_contact,contact_timezone,contact_start_local,contact_end_local)
values('92000000-0000-4000-8000-000000000001','SYNTH standalone consent lead',
  'SYNTH standalone consent lead','+919876543230','SYNTH test',true,
  '2026-12-20 10:00:00+05:30','Recipient consented before business profile',false,
  'Asia/Kolkata','00:00','24:00');
insert into public.leads(owner_id,name,company,phone,source)
values('92000000-0000-4000-8000-000000000001','SYNTH standalone secondary lead',
  'SYNTH standalone secondary lead','+919876543235','SYNTH test');
insert into public.lead_consent_events(lead_id,phone,previous_consented,consented,
  previous_do_not_contact,do_not_contact,evidence_source,changed_by)
select id,phone,false,true,false,false,'Recipient consented before business profile',owner_id
from public.leads where phone='+919876543230';
insert into public.call_history(lead_id,phone,outcome,duration_seconds,started_at,ended_at)
select id,phone,'completed',90,'2026-12-20 10:01:00+05:30','2026-12-20 10:02:30+05:30'
from public.leads where phone='+919876543230';
insert into public.recordings(call_history_id,lead_id,direction,status,original_filename)
select h.id,l.id,'outgoing','ready','SYNTH existing lead recording.mp3'
from public.call_history h join public.leads l on l.id=h.lead_id where l.phone='+919876543230';

insert into public.leads(owner_id,name,company,phone,source,do_not_contact,opted_out_at,consent_source)
values('92000000-0000-4000-8000-000000000001','SYNTH standalone DNC lead',
  'SYNTH standalone DNC lead','+919876543232','SYNTH test',true,
  '2026-12-20 11:00:00+05:30','Recipient requested no calls');
insert into public.leads(owner_id,name,company,phone,source)
values('92000000-0000-4000-8000-000000000001','SYNTH standalone owned by agent one',
  'SYNTH standalone owned by agent one','+919876543233','SYNTH test');

insert into public.business_profiles(id,company_name,created_by)
values('92000000-0000-4000-8000-000000000010','SYNTH existing business phone owner',
  '92000000-0000-4000-8000-000000000001');
insert into public.leads(owner_id,business_id,name,company,phone,source)
values('92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000010',
  'SYNTH legacy business lead','SYNTH existing business phone owner','+919876543231','SYNTH test');

set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','92000000-0000-4000-8000-000000000001',true);

do $$
declare
  v_lead_id uuid;
  v_call_id uuid;
  v_recording_id uuid;
  v_result jsonb;
  v_business_id uuid;
  v_phone_id uuid;
  v_dnc_business_id uuid;
  v_dnc_result jsonb;
  v_existing_result jsonb;
  v_before_businesses integer;
begin
  select id into v_lead_id from public.leads where phone='+919876543230';
  select id into v_call_id from public.call_history where lead_id=v_lead_id;
  select id into v_recording_id from public.recordings where lead_id=v_lead_id;
  v_result := public.crm_save_owned_business_profile_with_eligibility(
    null,'{"company_name":"SYNTH linked standalone lead","country":"India"}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('phone_raw','+91 98765 43230','phone_normalized','+99000000000',
        'is_primary',true,'label','main','consented_to_call',false,'consent_source',''),
      jsonb_build_object('phone_raw','9876543235','phone_normalized','wrong',
        'is_primary',false,'label','secondary','consented_to_call',false,'consent_source','')));
  v_business_id := (v_result->>'businessId')::uuid;
  select id into v_phone_id from public.business_phone_numbers
    where business_id=v_business_id and phone_normalized='+919876543230';
  if (select count(*) from public.leads where phone='+919876543230')<>1
    or not exists(select 1 from public.leads where id=v_lead_id and business_id=v_business_id
      and owner_id='92000000-0000-4000-8000-000000000001'
      and consented_to_call and consented_at='2026-12-20 10:00:00+05:30'
      and consent_source='Recipient consented before business profile' and not do_not_contact)
    or not exists(select 1 from public.business_phone_numbers where id=v_phone_id
      and consented_to_call and consented_at='2026-12-20 10:00:00+05:30'
      and consent_source='Recipient consented before business profile' and not do_not_contact
      and contact_start_local='00:00' and contact_end_local='24:00') then
    raise exception 'Authorized standalone lead was not linked in place with its ownership and consent preserved';
  end if;
  if not exists(select 1 from public.call_history where id=v_call_id and lead_id=v_lead_id)
    or not exists(select 1 from public.recordings where id=v_recording_id
      and lead_id=v_lead_id and call_history_id=v_call_id)
    or (select count(*) from public.lead_consent_events where lead_id=v_lead_id)<>1 then
    raise exception 'Linking replaced or detached existing call, recording, or consent-history references';
  end if;
  if (select count(*) from public.leads where phone in ('+919876543230','+919876543235')
        and business_id=v_business_id and owner_id='92000000-0000-4000-8000-000000000001')<>2
    or (select count(*) from public.business_phone_numbers where business_id=v_business_id)<>2 then
    raise exception 'Primary and secondary standalone phone leads were not both linked to the new business';
  end if;
  if (select count(*) from public.business_phone_consent_events where business_phone_id=v_phone_id
      and consented and source='Recipient consented before business profile' and changed_by=auth.uid())<>1 then
    raise exception 'Initial phone consent audit was not recorded from the preserved evidence';
  end if;

  v_dnc_result := public.crm_save_owned_business_profile_with_eligibility(
    null,'{"company_name":"SYNTH linked DNC standalone lead","country":"India"}'::jsonb,
    jsonb_build_array(jsonb_build_object('phone_raw','9876543232','phone_normalized','wrong',
      'is_primary',true,'label','main','consented_to_call',false,'consent_source','')));
  v_dnc_business_id := (v_dnc_result->>'businessId')::uuid;
  if not exists(select 1 from public.leads where phone='+919876543232'
      and business_id=v_dnc_business_id and owner_id='92000000-0000-4000-8000-000000000001'
      and do_not_contact and opted_out_at='2026-12-20 11:00:00+05:30')
    or not exists(select 1 from public.business_phone_numbers where business_id=v_dnc_business_id
      and phone_normalized='+919876543232' and do_not_contact
      and opted_out_at='2026-12-20 11:00:00+05:30') then
    raise exception 'Standalone DNC and opt-out state was not preserved';
  end if;

  select count(*) into v_before_businesses from public.business_profiles;
  perform set_config('request.jwt.claim.sub','92000000-0000-4000-8000-000000000002',true);
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH unauthorized standalone lead"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','9876543233','phone_normalized','wrong',
        'is_primary',true,'consented_to_call',false)));
    raise exception 'An agent linked a standalone lead owned by another agent';
  exception when unique_violation then
    if position('owned by another staff member' in sqlerrm)=0 then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub','92000000-0000-4000-8000-000000000001',true);
  if (select count(*) from public.business_profiles)<>v_before_businesses
    or (select business_id from public.leads where phone='+919876543233') is not null then
    raise exception 'Unauthorized standalone lead collision left a partial business or changed ownership';
  end if;

  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH business phone collision"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','9876543231','phone_normalized','wrong',
        'is_primary',true,'consented_to_call',false)));
    raise exception 'A phone assigned to another business was added as a new business';
  exception when unique_violation then
    if position('another active business' in sqlerrm)=0 then raise; end if;
  end;
  v_existing_result := public.crm_list_businesses('+919876543231','','','all',1,25);
  if not exists(select 1 from jsonb_array_elements(v_existing_result->'items') as x(item)
      where item->>'id'='92000000-0000-4000-8000-000000000010')
    or (select count(*) from public.leads where phone='+919876543231')<>1 then
    raise exception 'Existing business search did not find the linked lead or created a duplicate';
  end if;
end $$;

select set_config('request.jwt.claim.sub','92000000-0000-4000-8000-000000000002',true);
do $$
declare v_existing_result jsonb;
begin
  v_existing_result := public.crm_list_businesses('+919876543231','','','all',1,25);
  if jsonb_array_length(v_existing_result->'items')<>0 then
    raise exception 'Existing business search exposed another agent business through RLS';
  end if;
end $$;

reset role;
rollback;
\echo PASS Add Business links authorized standalone leads in place, preserves ownership/consent/call/recording refs, and surfaces existing-business search without merging
