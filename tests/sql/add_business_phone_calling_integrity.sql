\set ON_ERROR_STOP on
-- Disposable local migration regression. All rows below are synthetic and the
-- transaction is rolled back at the end of the file.
begin;

insert into auth.users(id,raw_user_meta_data) values
  ('91000000-0000-4000-8000-000000000001','{}'),
  ('91000000-0000-4000-8000-000000000002','{}'),
  ('91000000-0000-4000-8000-000000000003','{}');
insert into public.profiles(id,full_name,role) values
  ('91000000-0000-4000-8000-000000000001','SYNTH Add Business agent one','agent'),
  ('91000000-0000-4000-8000-000000000002','SYNTH Add Business agent two','agent'),
  ('91000000-0000-4000-8000-000000000003','SYNTH Add Business manager','manager');

do $$
begin
  if public.crm_normalize_business_phone('0091 98765-43210 ext 4') <> '+919876543210'
    or public.crm_normalize_business_phone('+1 (415) 555.0100') <> '+14155550100'
    or public.crm_normalize_business_phone('not a phone') is not null then
    raise exception 'Server phone normalization regression';
  end if;
  if not exists(select 1 from pg_indexes where schemaname='public'
      and indexname='business_phone_normalized_unique_idx' and indexdef ilike '%UNIQUE%') then
    raise exception 'Global business phone unique index was removed';
  end if;
  if has_function_privilege('anon',
      'public.crm_save_owned_business_profile_with_eligibility(uuid,jsonb,jsonb)','execute') then
    raise exception 'Anonymous callers can execute the owned business save RPC';
  end if;
end $$;

set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);

do $$
declare
  v_result jsonb;
  v_business uuid;
  v_primary_id uuid;
  v_secondary_id uuid;
  v_archived_result jsonb;
  v_archived_business uuid;
  v_event_count integer;
  v_owner_count integer;
  v_business_count integer;
begin
  select count(*) into v_event_count from public.business_phone_consent_events;
  v_result := public.crm_save_owned_business_profile_with_eligibility(
    null,
    '{"company_name":"SYNTH Add Business multi phone","city":"SYNTH Test City","country":"India"}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('phone_raw','9876543210','phone_normalized','+99000000000','is_primary',true,
        'label','main','consented_to_call',true,'consent_source','Recipient verbally confirmed on synthetic test'),
      jsonb_build_object('phone_raw','+91 98765-43211','phone_normalized','+99000000001','is_primary',false,
        'label','secondary','consented_to_call',false,'consent_source','')));
  v_business := (v_result->>'businessId')::uuid;
  if jsonb_array_length(v_result->'phones')<>2
    or v_result#>>'{phones,0,phone}'<>'+919876543210'
    or v_result#>>'{phones,1,phone}'<>'+919876543211' then
    raise exception 'Server did not normalize and report both saved phones: %',v_result;
  end if;
  if v_result#>>'{phones,0,reason}' in ('lead_missing','lead_forbidden','identity_mismatch')
    or v_result#>>'{phones,1,reason}'<>'lead_consent_missing' then
    raise exception 'Saved status did not report the actual linked-phone eligibility result: %',v_result;
  end if;
  if (select count(*) from public.business_phone_numbers where business_id=v_business)<>2
    or (select count(*) from public.leads where business_id=v_business
      and phone in ('+919876543210','+919876543211'))<>2 then
    raise exception 'Primary and secondary phones do not each have a linked lead';
  end if;
  select count(*) into v_owner_count from public.leads
    where business_id=v_business and owner_id=auth.uid();
  if v_owner_count<>2 then raise exception 'Phone leads did not inherit authorized staff ownership'; end if;
  select id into v_primary_id from public.business_phone_numbers
    where business_id=v_business and phone_normalized='+919876543210';
  select id into v_secondary_id from public.business_phone_numbers
    where business_id=v_business and phone_normalized='+919876543211';
  perform set_config('test.business_id',v_business::text,true);
  perform set_config('test.primary_phone_id',v_primary_id::text,true);
  if not exists(select 1 from public.business_phone_numbers where id=v_primary_id
      and is_primary and consented_to_call and consented_at is not null
      and consent_source='Recipient verbally confirmed on synthetic test' and not do_not_contact)
    or not exists(select 1 from public.leads where business_id=v_business and phone='+919876543210'
      and consented_to_call and consented_at is not null
      and consent_source='Recipient verbally confirmed on synthetic test' and not do_not_contact)
    or not exists(select 1 from public.business_phone_numbers where id=v_secondary_id
      and not consented_to_call and consented_at is null and not do_not_contact)
    or not exists(select 1 from public.leads where business_id=v_business and phone='+919876543211'
      and not consented_to_call and consented_at is null and not do_not_contact) then
    raise exception 'Per-phone consent did not persist to the matching phone and lead';
  end if;
  if (select count(*) from public.business_phone_consent_events where business_phone_id=v_primary_id
      and previous_consented=false and consented=true
      and source='Recipient verbally confirmed on synthetic test' and changed_by=auth.uid())<>1
    or (select count(*) from public.business_phone_consent_events where business_phone_id=v_secondary_id)<>0
    or (select count(*) from public.business_phone_consent_events)<>v_event_count+1 then
    raise exception 'Consent evidence event was missing, duplicated, or attributed incorrectly';
  end if;

  select count(*) into v_business_count from public.business_profiles
    where company_name like 'SYNTH Add Business%';
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH active duplicate rollback"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','0091 98765 43210','phone_normalized','bad',
        'is_primary',true,'consented_to_call',false)));
    raise exception 'Active phone collision unexpectedly saved';
  exception when unique_violation then
    if position('active business' in sqlerrm)=0 then raise; end if;
  end;
  if (select count(*) from public.business_profiles where company_name='SYNTH active duplicate rollback')<>0
    or (select count(*) from public.business_profiles where company_name like 'SYNTH Add Business%')<>v_business_count then
    raise exception 'Active duplicate collision left partial business records';
  end if;

  v_archived_result := public.crm_save_owned_business_profile_with_eligibility(null,
    '{"company_name":"SYNTH archived collision source"}'::jsonb,
    jsonb_build_array(jsonb_build_object('phone_raw','9876543212','phone_normalized','bad',
      'is_primary',true,'consented_to_call',false)));
  v_archived_business := (v_archived_result->>'businessId')::uuid;
  perform public.crm_archive_owned_business_profile(v_archived_business);
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH archived duplicate rollback"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','+91 98765 43212','phone_normalized','bad',
        'is_primary',true,'consented_to_call',false)));
    raise exception 'Archived phone collision unexpectedly saved';
  exception when unique_violation then
    if position('archived business' in sqlerrm)=0 then raise; end if;
  end;
  if exists(select 1 from public.business_profiles where company_name='SYNTH archived duplicate rollback') then
    raise exception 'Archived duplicate collision left a partial business';
  end if;

  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH missing evidence rollback"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','9876543214','phone_normalized','+919876543214',
        'is_primary',true,'consented_to_call',true,'consent_source','no')));
    raise exception 'Consent without evidence unexpectedly saved';
  exception when raise_exception then
    if position('Consent evidence' in sqlerrm)=0 then raise; end if;
  end;
  if (select count(*) from public.business_profiles where company_name='SYNTH missing evidence rollback')<>0 then
    raise exception 'Invalid consent evidence left a partial business';
  end if;
end $$;

-- Eligibility retains contact hours, consent, DNC, and revocation checks.
reset role;
update public.business_phone_numbers set contact_start_local='00:00',contact_end_local='24:00'
  where business_id=current_setting('test.business_id')::uuid;
update public.leads set contact_start_local='00:00',contact_end_local='24:00'
  where business_id=current_setting('test.business_id')::uuid;
update public.leads set contact_start_local='23:00',contact_end_local='23:59'
  where business_id=current_setting('test.business_id')::uuid and phone='+919876543210';
set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
do $$
declare v_check jsonb;
begin
  v_check := public.crm_manual_call_eligibility('+919876543210','2026-12-29 12:00:00+05:30'::timestamptz);
  if v_check->>'reason'<>'outside_contact_hours' then
    raise exception 'Contact-hour blocking reason changed: %',v_check;
  end if;
end $$;
reset role;
update public.leads set contact_start_local='00:00',contact_end_local='24:00'
  where business_id=current_setting('test.business_id')::uuid;
set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
do $$
declare v_check jsonb; v_phone_id uuid;
begin
  v_check := public.crm_manual_call_eligibility('+919876543210','2026-12-29 12:00:00+05:30'::timestamptz);
  if not (v_check->>'eligible')::boolean or v_check->>'reason'<>'eligible' then
    raise exception 'Consent phone should be eligible within contact hours: %',v_check;
  end if;
  v_check := public.crm_manual_call_eligibility('+919876543211','2026-12-29 12:00:00+05:30'::timestamptz);
  if v_check->>'reason'<>'lead_consent_missing' then
    raise exception 'Unchecked consent did not remain blocked: %',v_check;
  end if;
  v_phone_id := current_setting('test.primary_phone_id')::uuid;
  perform public.crm_set_business_phone_consent(v_phone_id,false,true,'Recipient requested no calls');
  v_check := public.crm_manual_call_eligibility('+919876543210','2026-12-29 12:00:00+05:30'::timestamptz);
  if v_check->>'reason'<>'lead_do_not_contact' then
    raise exception 'DNC blocking reason changed or was not mirrored to the lead: %',v_check;
  end if;
  perform public.crm_set_business_phone_consent(v_phone_id,false,false,'Recipient withdrew consent');
  v_check := public.crm_manual_call_eligibility('+919876543210','2026-12-29 12:00:00+05:30'::timestamptz);
  if v_check->>'reason'<>'lead_consent_missing'
    or exists(select 1 from public.business_phone_numbers where id=v_phone_id and consented_to_call) then
    raise exception 'Consent revocation did not remain blocked: %',v_check;
  end if;
end $$;

-- A failed audit sink must roll back the new profile, all phones, all leads,
-- consent state, and the attempted event together.
reset role;
create function pg_temp.fail_synthetic_consent_audit() returns trigger language plpgsql as $$
begin
  if new.source='FAIL AUDIT ROLLBACK' then raise exception 'Synthetic audit sink failure'; end if;
  return new;
end $$;
create trigger fail_synthetic_consent_audit before insert on public.business_phone_consent_events
for each row execute function pg_temp.fail_synthetic_consent_audit();
set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
do $$
declare v_before integer;
begin
  select count(*) into v_before from public.business_profiles;
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH atomic audit rollback"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','9876543215','phone_normalized','+919876543215',
        'is_primary',true,'consented_to_call',true,'consent_source','FAIL AUDIT ROLLBACK')));
    raise exception 'Synthetic audit failure did not abort save';
  exception when raise_exception then
    if position('Synthetic audit sink failure' in sqlerrm)=0 then raise; end if;
  end;
  if (select count(*) from public.business_profiles)<>v_before
    or exists(select 1 from public.business_profiles where company_name='SYNTH atomic audit rollback')
    or exists(select 1 from public.business_phone_numbers where phone_normalized='+919876543215')
    or exists(select 1 from public.leads where phone='+919876543215') then
    raise exception 'Failed audit left a partial business, phone, or lead';
  end if;
end $$;
reset role;
drop trigger fail_synthetic_consent_audit on public.business_phone_consent_events;

-- Phone lead ownership is not transferable through a profile-save RPC.
select set_config('test.business_id',
  (select id::text from public.business_profiles where company_name='SYNTH Add Business multi phone'),true);
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000002',true);
set role authenticated;
do $$
begin
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(
      current_setting('test.business_id')::uuid,
      '{"company_name":"SYNTH unauthorized edit"}'::jsonb,'[]'::jsonb);
    raise exception 'A different staff owner edited another agent business';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.business_phone_consent_events where
      business_id=current_setting('test.business_id')::uuid)<>0 then
    raise exception 'RLS exposed another agent phone-consent evidence';
  end if;
end $$;

-- Manager imports remain compatible; each imported phone gets an owned lead,
-- and imported data remains unconsented. Duplicates still go to review.
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000003',true);
do $$
declare
  v_import jsonb;
  v_repeat jsonb;
  v_import_id uuid;
  v_business uuid;
begin
  v_import := public.crm_import_business_dataset(
    '[{"rowNumber":2,"company":"SYNTH Imported Multi Phone","city":"SYNTH Import City","status":"valid","phones":[{"raw":"9876543220","normalized":"+919876543220","valid":true},{"raw":"9876543221","normalized":"+919876543221","valid":true}],"raw":{},"issues":[]}]'::jsonb,
    '{"headerRow":1,"totalPhysicalRows":2,"parsed":1,"valid":1,"duplicates":0,"missingPhone":0,"malformed":0}'::jsonb,
    '{}'::jsonb,'SYNTH imported multi-phone.csv');
  v_import_id := (v_import->>'importId')::uuid;
  select id into v_business from public.business_profiles where created_by_import_id=v_import_id;
  if (v_import->>'imported')::integer<>1 or (v_import->>'duplicates')::integer<>0
    or (select count(*) from public.business_phone_numbers where business_id=v_business)<>2
    or (select count(*) from public.leads where business_id=v_business
      and phone in ('+919876543220','+919876543221'))<>2
    or exists(select 1 from public.business_phone_numbers where business_id=v_business and consented_to_call)
    or exists(select 1 from public.leads where business_id=v_business and consented_to_call) then
    raise exception 'Multiple-phone import or default no-consent behavior regressed';
  end if;
  v_repeat := public.crm_import_business_dataset(
    '[{"rowNumber":2,"company":"SYNTH duplicate imported business","city":"Other City","status":"valid","phones":[{"raw":"9876543220","normalized":"+919876543220","valid":true}],"raw":{},"issues":[]}]'::jsonb,
    '{"headerRow":1,"totalPhysicalRows":2,"parsed":1,"valid":1,"duplicates":0,"missingPhone":0,"malformed":0}'::jsonb,
    '{}'::jsonb,'SYNTH duplicate import.csv');
  if (v_repeat->>'imported')::integer<>0 or (v_repeat->>'duplicates')::integer<>1
    or (select count(*) from public.business_profiles where company_name='SYNTH duplicate imported business')<>0 then
    raise exception 'Import duplicate review behavior changed';
  end if;
end $$;

-- A standalone CRM phone is retained for review instead of being imported as
-- a business number or merged with an unrelated business.
reset role;
insert into public.leads(owner_id,name,company,phone,source)
values('91000000-0000-4000-8000-000000000003','SYNTH standalone','SYNTH standalone','+919876543229','SYNTH test');
set role authenticated;
do $$
declare v_result jsonb; v_import uuid;
begin
  v_result := public.crm_import_business_dataset(
    '[{"rowNumber":2,"company":"SYNTH standalone duplicate","status":"valid","phones":[{"raw":"9876543229","normalized":"+919876543229","valid":true}],"raw":{},"issues":[]}]'::jsonb,
    '{"headerRow":1,"totalPhysicalRows":2,"parsed":1,"valid":1,"duplicates":0,"missingPhone":0,"malformed":0}'::jsonb,
    '{}'::jsonb,'SYNTH standalone duplicate.csv');
  v_import := (v_result->>'importId')::uuid;
  if (v_result->>'duplicates')::integer<>1 or exists(select 1 from public.business_phone_numbers
      where phone_normalized='+919876543229')
    or not exists(select 1 from public.lead_import_rows where import_id=v_import and status='duplicate'
      and duplicate_of is null and issue_messages::text ilike '%standalone CRM phone%') then
    raise exception 'Standalone CRM phone was imported or merged instead of retained for review';
  end if;
end $$;

reset role;
rollback;
\echo PASS Add Business server normalization, duplicate rollback, multi-phone links, atomic consent evidence, import compatibility, and RLS
\n