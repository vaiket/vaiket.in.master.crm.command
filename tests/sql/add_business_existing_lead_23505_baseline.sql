\set ON_ERROR_STOP on
-- Reproduce the live 002 regression before migration 202612300001 fixes it.
begin;
insert into auth.users(id,raw_user_meta_data)
values('93000000-0000-4000-8000-000000000001','{}');
insert into public.profiles(id,full_name,role)
values('93000000-0000-4000-8000-000000000001','SYNTH Add Business regression owner','agent');
insert into public.leads(owner_id,name,company,phone,source)
values('93000000-0000-4000-8000-000000000001','SYNTH standalone Add Business lead',
  'SYNTH standalone Add Business lead','+919876543234','SYNTH test');

set role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','93000000-0000-4000-8000-000000000001',true);
do $$
begin
  begin
    perform public.crm_save_owned_business_profile_with_eligibility(null,
      '{"company_name":"SYNTH reproduce Add Business 23505"}'::jsonb,
      jsonb_build_array(jsonb_build_object('phone_raw','9876543234','phone_normalized','ignored',
        'is_primary',true,'label','main','consented_to_call',false)));
    raise exception 'Expected the migration 002 standalone-lead 23505 regression';
  exception when unique_violation then
    if sqlerrm <> 'This phone number is already assigned to an existing CRM lead.' then raise; end if;
  end;
end $$;
reset role;
rollback;
\echo PASS reproduced the Add Business standalone-lead 23505 on migration 002 before the fix
