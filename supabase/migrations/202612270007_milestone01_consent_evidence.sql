-- Immutable evidence for standalone lead consent and explicit opt-out timestamps.
alter table public.leads alter column owner_id set default auth.uid();
create table if not exists public.lead_consent_events (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id),
  phone text,
  previous_consented boolean not null,
  consented boolean not null,
  previous_do_not_contact boolean not null,
  do_not_contact boolean not null,
  evidence_source text not null,
  changed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists lead_consent_events_lead_idx on public.lead_consent_events(lead_id,created_at desc);
alter table public.lead_consent_events enable row level security;
create policy "assigned staff read lead consent events" on public.lead_consent_events
  for select to authenticated using (public.crm_can_access_lead(lead_id));
grant select on public.lead_consent_events to authenticated;

create or replace function public.crm_set_lead_consent(
  p_lead_id uuid, p_consented boolean, p_do_not_contact boolean, p_source text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_lead public.leads%rowtype;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_consented is null or p_do_not_contact is null or (p_consented and p_do_not_contact)
     or length(trim(coalesce(p_source,''))) < 5 or length(p_source) > 300 then
    raise exception 'Valid consent state and evidence source are required';
  end if;
  select * into v_lead from public.leads where id = p_lead_id and business_id is null for update;
  if not found then raise exception 'Standalone lead not found'; end if;
  if not public.crm_can_access_lead(p_lead_id) then
    raise exception 'Lead access required' using errcode = '42501';
  end if;
  update public.leads set consented_to_call = p_consented,
    consented_at = case when p_consented then now() else null end,
    do_not_contact = p_do_not_contact,
    opted_out_at = case when p_do_not_contact then now() else null end,
    consent_source = trim(p_source), updated_at = now()
    where id = p_lead_id;
  insert into public.lead_consent_events(lead_id,phone,previous_consented,consented,
    previous_do_not_contact,do_not_contact,evidence_source,changed_by)
    values (p_lead_id,v_lead.phone,v_lead.consented_to_call,p_consented,
      v_lead.do_not_contact,p_do_not_contact,trim(p_source),auth.uid());
end $$;

create or replace function public.crm_set_business_phone_consent(
  p_phone_id uuid, p_consented boolean, p_do_not_contact boolean, p_source text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone public.business_phone_numbers%rowtype; v_archived timestamptz;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_consented is null or p_do_not_contact is null or (p_consented and p_do_not_contact)
     or length(trim(coalesce(p_source,''))) < 5 or length(p_source) > 300 then
    raise exception 'Valid consent state and evidence source are required';
  end if;
  select * into v_phone from public.business_phone_numbers where id = p_phone_id for update;
  if not found then raise exception 'Phone number not found'; end if;
  if not exists (select 1 from public.leads where business_id = v_phone.business_id
    and phone = v_phone.phone_normalized and (owner_id = auth.uid() or public.is_manager())) then
    raise exception 'Lead access required' using errcode = '42501';
  end if;
  select deleted_at into v_archived from public.business_profiles where id = v_phone.business_id;
  if v_archived is not null then raise exception 'Archived profiles cannot receive call consent'; end if;
  update public.business_phone_numbers set consented_to_call = p_consented,
    do_not_contact = p_do_not_contact,
    consented_at = case when p_consented then now() else null end,
    opted_out_at = case when p_do_not_contact then now() else null end,
    consent_source = trim(p_source),updated_at = now() where id = p_phone_id;
  update public.leads set consented_to_call = p_consented, do_not_contact = p_do_not_contact,
    consented_at = case when p_consented then now() else null end,
    opted_out_at = case when p_do_not_contact then now() else null end,
    consent_source = trim(p_source),updated_at = now()
    where business_id = v_phone.business_id and phone = v_phone.phone_normalized;
end $$;
