-- Run against an existing staff account. All test data is rolled back.
begin;
select set_config('request.jwt.claim.sub', (select id::text from public.profiles order by created_at limit 1), true);
set local role authenticated;
do $$
declare
  v_business uuid;
  v_empty uuid;
  v_phone uuid;
  v_second_phone uuid;
  v_old_count integer;
begin
  if not public.is_staff() then raise exception 'No staff account available for RPC test'; end if;
  select count(*) into v_old_count from public.business_phone_consent_events;
  v_empty := public.crm_save_business_profile(null, '{"company_name":"No-phone transaction test"}'::jsonb, '[]'::jsonb);
  if not exists (select 1 from public.leads where business_id = v_empty and phone is null and not consented_to_call) then
    raise exception 'No-phone profile was not saved as call-ineligible';
  end if;
  perform public.crm_archive_business_profile(v_empty);
  v_business := public.crm_save_business_profile(null,
    '{"company_name":"CRM action transaction test","city":"Test city","notes":"Rolled back"}'::jsonb,
    '[{"phone_raw":"+14155550123","phone_normalized":"+14155550123","label":"main","is_primary":true}]'::jsonb);
  select id into v_phone from public.business_phone_numbers where business_id = v_business;
  if v_phone is null or not exists (select 1 from public.leads where business_id = v_business and consented_to_call = false) then
    raise exception 'Create did not produce an ineligible linked lead';
  end if;
  perform public.crm_set_business_phone_consent(v_phone, true, false, 'Verified test consent, rolled back');
  if not exists (select 1 from public.leads where business_id = v_business and consented_to_call = true) then
    raise exception 'Consent did not reach the linked lead';
  end if;
  if (select count(*) from public.business_phone_consent_events) <> v_old_count + 1 then
    raise exception 'Consent audit event missing';
  end if;
  perform public.crm_save_business_profile(v_business,
    '{"company_name":"Edited transaction test","city":"New city","notes":"Rolled back"}'::jsonb,
    jsonb_build_array(jsonb_build_object('id',v_phone,'phone_raw','+14155550124',
      'phone_normalized','+14155550124','label','main','is_primary',true)));
  if not exists (select 1 from public.business_profiles where id = v_business and company_name = 'Edited transaction test')
     or not exists (select 1 from public.leads where business_id = v_business and phone = '+14155550124' and not consented_to_call)
     or (select count(*) from public.business_phone_consent_events) <> v_old_count + 2 then
    raise exception 'Profile edit did not revoke consent and synchronize the linked lead';
  end if;
  perform public.crm_save_business_profile(v_business,
    '{"company_name":"Two phone transaction test"}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('id',v_phone,'phone_raw','+14155550124','phone_normalized','+14155550124','label','main','is_primary',true),
      jsonb_build_object('phone_raw','+14155550125','phone_normalized','+14155550125','label','alternate','is_primary',false)));
  select id into v_second_phone from public.business_phone_numbers
    where business_id = v_business and phone_normalized = '+14155550125';
  insert into public.leads (business_id, name, company, phone) values
    (v_business, 'Second linked lead', 'Second linked lead', '+14155550125');
  perform public.crm_save_business_profile(v_business,
    '{"company_name":"Primary switched transaction test"}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('id',v_phone,'phone_raw','+14155550124','phone_normalized','+14155550124','label','main','is_primary',false),
      jsonb_build_object('id',v_second_phone,'phone_raw','+14155550125','phone_normalized','+14155550125','label','alternate','is_primary',true)));
  if (select count(*) from public.leads where business_id = v_business and company = 'Primary switched transaction test') <> 2
     or (select count(*) from public.leads where business_id = v_business and phone in ('+14155550124','+14155550125')) <> 2 then
    raise exception 'Primary switch changed a linked lead phone or left profile details stale';
  end if;
  perform public.crm_archive_business_profile(v_business);
  if not exists (select 1 from public.business_profiles where id = v_business and deleted_at is not null)
     or not exists (select 1 from public.business_phone_numbers where id = v_phone and do_not_contact and not consented_to_call)
     or not exists (select 1 from public.leads where business_id = v_business and do_not_contact and not consented_to_call) then
    raise exception 'Archive did not block every calling path';
  end if;
  raise notice 'Profile create, phone edit revocation, consent audit, multiple linked leads, primary switch, and safe archive passed';
end $$;
rollback;
