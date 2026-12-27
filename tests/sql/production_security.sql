\set ON_ERROR_STOP on
-- Disposable PostgreSQL only; all identities and customer records are synthetic.
insert into auth.users(id) values
  ('10000000-0000-4000-8000-000000000004'),
  ('10000000-0000-4000-8000-000000000005'),
  ('10000000-0000-4000-8000-000000000006');
insert into public.profiles(id,full_name,role) values
  ('10000000-0000-4000-8000-000000000005','Other agent','agent'),
  ('10000000-0000-4000-8000-000000000006','Manager','manager');

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000004',false);
do $$ begin
  if public.is_staff() or public.is_manager() then raise exception 'Unprovisioned user has staff access'; end if;
  if exists (select 1 from public.leads) or exists (select 1 from public.business_profiles)
    or exists (select 1 from public.recordings) or exists (select 1 from public.ai_agents)
    or exists (select 1 from public.profiles) then raise exception 'Unprovisioned user can read protected data'; end if;
  begin
    insert into public.profiles(id,role) values (auth.uid(),'agent');
    raise exception 'Self-provisioning succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000005',false);
do $$ begin
  if exists (select 1 from public.leads where id = '30000000-0000-4000-8000-000000000001')
    or exists (select 1 from public.business_profiles where id = '40000000-0000-4000-8000-000000000001')
    or exists (select 1 from public.recordings) then raise exception 'Cross-agent customer data visible'; end if;
  update public.ai_agents set system_prompt = 'tampered' where id = '20000000-0000-4000-8000-000000000001';
  if found then raise exception 'Agent changed AI settings'; end if;
end $$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000006',false);
do $$ begin
  if not public.is_manager() or not exists (select 1 from public.leads where id = '30000000-0000-4000-8000-000000000001') then
    raise exception 'Manager boundary failed';
  end if;
end $$;
reset role;

set role service_role;
do $$ begin
  begin
    perform public.crm_provision_employee('10000000-0000-4000-8000-000000000006',
      '10000000-0000-4000-8000-000000000004','Promoted','agent');
    raise exception 'Manager provisioned employee';
  exception when insufficient_privilege then null;
  end;
  perform public.crm_provision_employee('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000004','Approved employee','agent');
  if not exists (select 1 from public.employee_provision_events where employee_id = '10000000-0000-4000-8000-000000000004') then
    raise exception 'Provision audit missing';
  end if;
end $$;
reset role;

do $$ begin
  begin
    delete from public.leads where id = '30000000-0000-4000-8000-000000000001';
    raise exception 'Call history lead deletion was allowed';
  exception when integrity_constraint_violation then null;
  end;
  if not exists (select 1 from public.call_history where lead_id = '30000000-0000-4000-8000-000000000001') then
    raise exception 'Call history was lost';
  end if;
end $$;
