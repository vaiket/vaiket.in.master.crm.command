-- Manual calling exception for the single production test number. The normal
-- crm_call_eligibility function remains the queue and campaign decision.
-- The admission source guard prevents replacing an unreviewed live function.
do $$
begin
  if (select md5(prosrc) from pg_proc
      where oid = 'public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure)
      <> '73b53d52e180445bab0ec027a8df97bd' then
    raise exception 'Review live crm_admit_vobiz_call before applying test-number migration';
  end if;
  if (select md5(prosrc) from pg_proc
      where oid = 'public.crm_call_eligibility(text,timestamptz)'::regprocedure)
      <> 'dd3554a547931d766d921f2c049169fd' then
    raise exception 'Review live crm_call_eligibility before applying test-number migration';
  end if;
  if exists (select 1 from public.leads where phone = '+917992458570'
      and (business_id is not null or contact_start_local <> time '00:00'
        or contact_end_local <> time '24:00')) then
    raise exception 'Test lead must remain standalone with its existing 24-hour contact window';
  end if;
end $$;

create table public.crm_manual_test_call_exception (
  phone text primary key check (phone = '+917992458570'),
  lead_id uuid not null references public.leads(id) on delete restrict,
  enabled boolean not null,
  reason text not null check (length(trim(reason)) between 10 and 300),
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);
alter table public.crm_manual_test_call_exception enable row level security;
revoke all on public.crm_manual_test_call_exception from public, anon, authenticated;
grant select on public.crm_manual_test_call_exception to authenticated, service_role;
create policy "admins read manual test exception" on public.crm_manual_test_call_exception
  for select to authenticated using (exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'));

create table public.crm_manual_test_call_exception_audit (
  id bigint generated always as identity primary key,
  phone text not null check (phone = '+917992458570'),
  lead_id uuid not null references public.leads(id) on delete restrict,
  previous_enabled boolean,
  enabled boolean not null,
  source text not null check (source in ('migration','admin_rpc')),
  reason text not null,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);
alter table public.crm_manual_test_call_exception_audit enable row level security;
revoke all on public.crm_manual_test_call_exception_audit from public, anon, authenticated;
grant select on public.crm_manual_test_call_exception_audit to authenticated, service_role;
create policy "admins read manual test exception audit" on public.crm_manual_test_call_exception_audit
  for select to authenticated using (exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Empty development databases get the schema only. The existing production
-- lead receives the one enabled row and an attributable migration audit row.
with configured as (
  insert into public.crm_manual_test_call_exception(phone,lead_id,enabled,reason)
    select phone,id,true,'Approved production manual test number; daily cap only'
    from public.leads where phone = '+917992458570' and business_id is null
      and contact_start_local = time '00:00' and contact_end_local = time '24:00'
    returning phone,lead_id,enabled,reason
)
insert into public.crm_manual_test_call_exception_audit
  (phone,lead_id,previous_enabled,enabled,source,reason)
  select phone,lead_id,null,enabled,'migration',reason from configured;

create or replace function public.crm_set_manual_test_call_exception(
  p_enabled boolean, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lead_id uuid;
  v_previous boolean;
begin
  if auth.role() <> 'authenticated' or not exists (
      select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_enabled is null or length(trim(coalesce(p_reason,''))) not between 10 and 300 then
    raise exception 'An explicit state and audit reason are required';
  end if;
  select id into v_lead_id from public.leads where phone = '+917992458570'
    and business_id is null and contact_start_local = time '00:00'
    and contact_end_local = time '24:00';
  if v_lead_id is null then raise exception 'Configured test lead or 24-hour window is missing'; end if;
  select enabled into v_previous from public.crm_manual_test_call_exception
    where phone = '+917992458570' for update;
  if found then
    update public.crm_manual_test_call_exception set lead_id = v_lead_id,
      enabled = p_enabled, reason = trim(p_reason), changed_by = auth.uid(), changed_at = now()
      where phone = '+917992458570';
  else
    insert into public.crm_manual_test_call_exception
      (phone,lead_id,enabled,reason,changed_by)
      values ('+917992458570',v_lead_id,p_enabled,trim(p_reason),auth.uid());
  end if;
  insert into public.crm_manual_test_call_exception_audit
    (phone,lead_id,previous_enabled,enabled,source,reason,changed_by)
    values ('+917992458570',v_lead_id,v_previous,p_enabled,'admin_rpc',trim(p_reason),auth.uid());
end $$;
revoke all on function public.crm_set_manual_test_call_exception(boolean,text) from public, anon, service_role;
grant execute on function public.crm_set_manual_test_call_exception(boolean,text) to authenticated;

-- Only manual admission uses this preview. Consent, DNC, ownership, and
-- contact hours remain in the base function. Recent-call cooldown stays active.
create or replace function public.crm_manual_call_eligibility(
  p_phone text, p_at timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_check jsonb;
  v_lead_id uuid;
begin
  v_check := public.crm_call_eligibility(p_phone,p_at);
  if p_phone <> '+917992458570' or v_check->>'reason' <> 'daily_attempt_limit' then
    return v_check;
  end if;
  v_lead_id := (v_check->>'leadId')::uuid;
  if not exists (select 1 from public.crm_manual_test_call_exception
      where phone = p_phone and lead_id = v_lead_id and enabled) then
    return v_check;
  end if;
  if exists (select 1 from public.call_history
      where lead_id = v_lead_id and started_at >= p_at - interval '15 minutes') then
    return jsonb_set(v_check,'{reason}',to_jsonb('recent_attempt_cooldown'::text));
  end if;
  return v_check || jsonb_build_object('eligible',true,'reason','manual_test_exception');
end $$;
revoke all on function public.crm_manual_call_eligibility(text,timestamptz) from public, anon;
grant execute on function public.crm_manual_call_eligibility(text,timestamptz) to authenticated, service_role;

-- Preserve the deployed admission function byte for byte apart from this one
-- eligibility call. It still enforces its advisory lock and one active slot.
do $$
declare
  v_sql text := pg_get_functiondef('public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure);
  v_old text := 'v_check := public.crm_call_eligibility(p_phone, now());';
begin
  if length(v_sql) - length(replace(v_sql,v_old,'')) <> length(v_old) then
    raise exception 'Admission eligibility call differs from reviewed version';
  end if;
  execute replace(v_sql,v_old,'v_check := public.crm_manual_call_eligibility(p_phone, now());');
end $$;

-- The function replacement must not change its service-role-only grant.
revoke all on function public.crm_admit_vobiz_call(uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.crm_admit_vobiz_call(uuid,uuid,text,uuid) to service_role;
