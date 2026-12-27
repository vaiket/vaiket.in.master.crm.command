-- Atomic staff actions for business profiles. Deletion is an archive so call history survives.
alter table public.business_profiles add column if not exists deleted_at timestamptz;
create index if not exists business_profiles_active_idx on public.business_profiles(created_at desc) where deleted_at is null;

create table if not exists public.business_phone_consent_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.business_profiles(id) on delete set null,
  business_phone_id uuid references public.business_phone_numbers(id) on delete set null,
  phone_before text not null,
  phone_after text not null,
  previous_consented boolean not null,
  consented boolean not null,
  previous_do_not_contact boolean not null,
  do_not_contact boolean not null,
  source text not null,
  changed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists business_phone_consent_events_phone_idx on public.business_phone_consent_events(business_phone_id, created_at desc);
alter table public.business_phone_consent_events enable row level security;
drop policy if exists "staff can read business phone consent events" on public.business_phone_consent_events;
create policy "staff can read business phone consent events" on public.business_phone_consent_events for select to authenticated using (public.is_staff());
grant select on public.business_phone_consent_events to authenticated;

create or replace function public.log_business_phone_consent_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.consented_to_call is distinct from new.consented_to_call
     or old.do_not_contact is distinct from new.do_not_contact
     or old.phone_normalized is distinct from new.phone_normalized
     or old.consent_source is distinct from new.consent_source then
    insert into public.business_phone_consent_events
      (business_id, business_phone_id, phone_before, phone_after, previous_consented, consented,
       previous_do_not_contact, do_not_contact, source, changed_by)
    values (new.business_id, new.id, old.phone_normalized, new.phone_normalized,
      old.consented_to_call, new.consented_to_call, old.do_not_contact, new.do_not_contact,
      coalesce(nullif(new.consent_source, ''), 'Profile update'), auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists business_phone_consent_change on public.business_phone_numbers;
create trigger business_phone_consent_change after update on public.business_phone_numbers
for each row execute function public.log_business_phone_consent_change();

create or replace function public.crm_save_business_profile(p_business_id uuid, p_profile jsonb, p_phones jsonb)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  v_id uuid := p_business_id;
  v_company text := trim(coalesce(p_profile->>'company_name', ''));
  v_phone jsonb;
  v_phone_id uuid;
  v_normalized text;
  v_previous_normalized text;
  v_raw text;
  v_primary_count integer := 0;
  v_existing_count integer;
  v_supplied_count integer := 0;
  v_seen_ids uuid[] := '{}';
  v_seen_numbers text[] := '{}';
  v_primary public.business_phone_numbers%rowtype;
  v_lead_id uuid;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if v_company = '' or length(v_company) > 200 then raise exception 'Enter a business name of at most 200 characters'; end if;
  if jsonb_typeof(p_profile) <> 'object' or jsonb_typeof(p_phones) <> 'array' or jsonb_array_length(p_phones) > 20 then
    raise exception 'Invalid business profile or phone list';
  end if;

  if v_id is null then
    insert into public.business_profiles (company_name, branch_name, area, city, district, state, country, category, website, notes, source, created_by)
    values (v_company, trim(coalesce(p_profile->>'branch_name','')), trim(coalesce(p_profile->>'area','')),
      trim(coalesce(p_profile->>'city','')), trim(coalesce(p_profile->>'district','')),
      trim(coalesce(p_profile->>'state','')), coalesce(nullif(trim(coalesce(p_profile->>'country','')), ''), 'India'),
      trim(coalesce(p_profile->>'category','')), nullif(trim(coalesce(p_profile->>'website','')), ''),
      trim(coalesce(p_profile->>'notes','')), 'Manual', auth.uid()) returning id into v_id;
  else
    if exists (select 1 from public.call_history h join public.leads l on l.id = h.lead_id
      where l.business_id = v_id and h.ended_at is null
        and h.outcome in ('initiated','ringing','answered','in-progress','provider_unconfirmed')) then
      raise exception 'End the active call before editing this profile';
    end if;
    update public.business_profiles set company_name = v_company,
      branch_name = trim(coalesce(p_profile->>'branch_name','')),
      area = trim(coalesce(p_profile->>'area','')), city = trim(coalesce(p_profile->>'city','')),
      district = trim(coalesce(p_profile->>'district','')), state = trim(coalesce(p_profile->>'state','')),
      country = coalesce(nullif(trim(coalesce(p_profile->>'country','')), ''), 'India'),
      category = trim(coalesce(p_profile->>'category','')),
      website = nullif(trim(coalesce(p_profile->>'website','')), ''),
      notes = trim(coalesce(p_profile->>'notes','')), updated_at = now()
    where id = v_id and deleted_at is null;
    if not found then raise exception 'Business profile is unavailable'; end if;
  end if;

  select count(*) into v_existing_count from public.business_phone_numbers where business_id = v_id;
  for v_phone in select value from jsonb_array_elements(p_phones) loop
    v_raw := trim(coalesce(v_phone->>'phone_raw',''));
    v_normalized := trim(coalesce(v_phone->>'phone_normalized',''));
    if v_raw = '' or length(v_raw) > 40 or v_normalized !~ '^\+[1-9][0-9]{7,14}$' then
      raise exception 'Enter a valid E.164 phone number';
    end if;
    if v_normalized = any(v_seen_numbers) then raise exception 'A phone number appears more than once'; end if;
    v_seen_numbers := array_append(v_seen_numbers, v_normalized);
    if coalesce((v_phone->>'is_primary')::boolean, false) then v_primary_count := v_primary_count + 1; end if;
    if v_primary_count > 1 then raise exception 'Select only one primary phone'; end if;
    v_phone_id := nullif(v_phone->>'id','')::uuid;
    if v_phone_id is null then
      insert into public.business_phone_numbers (business_id, phone_raw, phone_normalized, label, is_primary, source)
      values (v_id, v_raw, v_normalized, coalesce(nullif(trim(v_phone->>'label'),''),'main'),
        coalesce((v_phone->>'is_primary')::boolean,false), 'Manual');
    else
      if v_phone_id = any(v_seen_ids) then raise exception 'A phone entry appears more than once'; end if;
      v_seen_ids := array_append(v_seen_ids, v_phone_id);
      v_supplied_count := v_supplied_count + 1;
      select phone_normalized into v_previous_normalized from public.business_phone_numbers
      where id = v_phone_id and business_id = v_id for update;
      if not found then raise exception 'A phone entry does not belong to this business'; end if;
      update public.business_phone_numbers set phone_raw = v_raw, phone_normalized = v_normalized,
        label = coalesce(nullif(trim(v_phone->>'label'),''),'main'),
        is_primary = coalesce((v_phone->>'is_primary')::boolean,false),
        consented_to_call = case when phone_normalized = v_normalized then consented_to_call else false end,
        consented_at = case when phone_normalized = v_normalized then consented_at else null end,
        consent_source = case when phone_normalized = v_normalized then consent_source else 'Phone number changed; consent revoked' end,
        do_not_contact = case when phone_normalized = v_normalized then do_not_contact else false end,
        updated_at = now()
      where id = v_phone_id and business_id = v_id;
      if v_previous_normalized <> v_normalized then
        update public.call_queue_items set status = 'skipped', last_error = 'Phone number changed; consent revoked', completed_at = now()
        where lead_id in (select id from public.leads where business_id = v_id and phone = v_previous_normalized)
          and status in ('pending','retry_scheduled');
        update public.leads set phone = v_normalized, consented_to_call = false, consented_at = null,
          consent_source = 'Phone number changed; consent revoked', do_not_contact = false, updated_at = now()
        where business_id = v_id and phone = v_previous_normalized;
      end if;
    end if;
  end loop;
  if v_supplied_count <> v_existing_count then raise exception 'Reload the profile before editing its phone list'; end if;
  if jsonb_array_length(p_phones) > 0 and v_primary_count <> 1 then raise exception 'Select a primary phone'; end if;

  select * into v_primary from public.business_phone_numbers where business_id = v_id and is_primary limit 1;
  -- Reuse the lead already associated with the selected primary number when one exists.
  -- Imported businesses can have more than one linked lead, and phone is globally unique.
  select id into v_lead_id from public.leads
  where business_id = v_id and phone = v_primary.phone_normalized order by created_at limit 1;
  if v_lead_id is null then
    select id into v_lead_id from public.leads where business_id = v_id order by created_at limit 1;
  end if;
  update public.leads set name = v_company, company = v_company,
    notes = trim(coalesce(p_profile->>'notes','')), branch_name = trim(coalesce(p_profile->>'branch_name','')),
    country = coalesce(nullif(trim(coalesce(p_profile->>'country','')), ''), 'India'),
    state = trim(coalesce(p_profile->>'state','')), district = trim(coalesce(p_profile->>'district','')),
    city = trim(coalesce(p_profile->>'city','')), area = trim(coalesce(p_profile->>'area','')),
    category = trim(coalesce(p_profile->>'category','')), updated_at = now()
  where business_id = v_id;
  if v_lead_id is null then
    insert into public.leads (business_id, name, company, phone, source, notes, branch_name, country, state, district, city, area, category,
      consented_to_call, consented_at, consent_source, do_not_contact)
    values (v_id, v_company, v_company, v_primary.phone_normalized, 'Manual', trim(coalesce(p_profile->>'notes','')),
      trim(coalesce(p_profile->>'branch_name','')), coalesce(nullif(trim(coalesce(p_profile->>'country','')), ''), 'India'),
      trim(coalesce(p_profile->>'state','')), trim(coalesce(p_profile->>'district','')), trim(coalesce(p_profile->>'city','')),
      trim(coalesce(p_profile->>'area','')), trim(coalesce(p_profile->>'category','')),
      coalesce(v_primary.consented_to_call,false), v_primary.consented_at, v_primary.consent_source, coalesce(v_primary.do_not_contact,false));
  else
    update public.leads set name = v_company, company = v_company, phone = v_primary.phone_normalized,
      notes = trim(coalesce(p_profile->>'notes','')), branch_name = trim(coalesce(p_profile->>'branch_name','')),
      country = coalesce(nullif(trim(coalesce(p_profile->>'country','')), ''), 'India'),
      state = trim(coalesce(p_profile->>'state','')), district = trim(coalesce(p_profile->>'district','')),
      city = trim(coalesce(p_profile->>'city','')), area = trim(coalesce(p_profile->>'area','')),
      category = trim(coalesce(p_profile->>'category','')),
      consented_to_call = coalesce(v_primary.consented_to_call,false), consented_at = v_primary.consented_at,
      consent_source = v_primary.consent_source, do_not_contact = coalesce(v_primary.do_not_contact,false), updated_at = now()
    where id = v_lead_id;
  end if;
  return v_id;
end $$;

create or replace function public.crm_set_business_phone_consent(p_phone_id uuid, p_consented boolean, p_do_not_contact boolean, p_source text)
returns void language plpgsql security invoker set search_path = public as $$
declare
  v_phone public.business_phone_numbers%rowtype;
  v_deleted_at timestamptz;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_consented is null or p_do_not_contact is null or (p_consented and p_do_not_contact) then
    raise exception 'Consent and do-not-contact settings conflict';
  end if;
  if length(trim(coalesce(p_source,''))) < 5 or length(p_source) > 300 then
    raise exception 'Record how the recipient gave or withdrew consent';
  end if;
  select p.* into v_phone from public.business_phone_numbers p where p.id = p_phone_id for update;
  if not found then raise exception 'Phone number not found'; end if;
  select deleted_at into v_deleted_at from public.business_profiles where id = v_phone.business_id;
  if v_deleted_at is not null then raise exception 'Archived profiles cannot receive call consent'; end if;
  update public.business_phone_numbers set consented_to_call = p_consented, do_not_contact = p_do_not_contact,
    consented_at = case when p_consented then now() else null end,
    consent_source = trim(p_source), updated_at = now() where id = p_phone_id;
  update public.leads set consented_to_call = p_consented, do_not_contact = p_do_not_contact,
    consented_at = case when p_consented then now() else null end,
    consent_source = trim(p_source), updated_at = now()
  where business_id = v_phone.business_id and phone = v_phone.phone_normalized;
end $$;

create or replace function public.crm_archive_business_profile(p_business_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if exists (select 1 from public.call_history h join public.leads l on l.id = h.lead_id
    where l.business_id = p_business_id and h.ended_at is null
      and h.outcome in ('initiated','ringing','answered','in-progress','provider_unconfirmed')) then
    raise exception 'End the active call before deleting this profile';
  end if;
  if exists (select 1 from public.call_queue_items q join public.leads l on l.id = q.lead_id
    where l.business_id = p_business_id and q.status = 'calling') then
    raise exception 'Wait for the running queue item before deleting this profile';
  end if;
  update public.business_profiles set deleted_at = now(), updated_at = now()
  where id = p_business_id and deleted_at is null;
  if not found then raise exception 'Business profile is unavailable'; end if;
  update public.business_phone_numbers set consented_to_call = false, do_not_contact = true,
    consented_at = null, consent_source = 'Business profile archived', updated_at = now()
  where business_id = p_business_id;
  update public.leads set consented_to_call = false, do_not_contact = true,
    consented_at = null, consent_source = 'Business profile archived', updated_at = now()
  where business_id = p_business_id;
  update public.call_queue_items set status = 'skipped', last_error = 'Business profile archived', completed_at = now()
  where lead_id in (select id from public.leads where business_id = p_business_id)
    and status in ('pending','retry_scheduled');
end $$;

revoke all on function public.crm_save_business_profile(uuid,jsonb,jsonb) from public;
revoke all on function public.crm_set_business_phone_consent(uuid,boolean,boolean,text) from public;
revoke all on function public.crm_archive_business_profile(uuid) from public;
grant execute on function public.crm_save_business_profile(uuid,jsonb,jsonb) to authenticated;
grant execute on function public.crm_set_business_phone_consent(uuid,boolean,boolean,text) to authenticated;
grant execute on function public.crm_archive_business_profile(uuid) to authenticated;
