-- Assign customer records to their lead owner; managers retain workspace access.
create or replace function public.crm_can_access_business(p_business_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_manager() or exists (
    select 1 from public.leads where business_id = p_business_id and owner_id = auth.uid());
$$;
revoke all on function public.crm_can_access_business(uuid) from public;
grant execute on function public.crm_can_access_business(uuid) to authenticated;

drop policy if exists "staff can manage leads" on public.leads;
create policy "assigned staff read leads" on public.leads for select to authenticated
  using (public.is_manager() or owner_id = auth.uid());
create policy "staff create owned leads" on public.leads for insert to authenticated
  with check (public.is_manager() or (public.is_staff() and owner_id = auth.uid()
    and (business_id is null or public.crm_can_access_business(business_id))));
create policy "assigned staff update leads" on public.leads for update to authenticated
  using (public.is_manager() or owner_id = auth.uid())
  with check (public.is_manager() or (owner_id = auth.uid()
    and (business_id is null or public.crm_can_access_business(business_id))));

drop policy if exists "staff can manage business profiles" on public.business_profiles;
create policy "assigned staff read businesses" on public.business_profiles for select to authenticated
  using (public.crm_can_access_business(id));
create policy "staff create businesses" on public.business_profiles for insert to authenticated
  with check (public.is_staff() and (created_by = auth.uid() or public.is_manager()));
create policy "assigned staff update businesses" on public.business_profiles for update to authenticated
  using (public.crm_can_access_business(id)) with check (public.crm_can_access_business(id));
drop policy if exists "staff can manage business phones" on public.business_phone_numbers;
create policy "assigned staff read business phones" on public.business_phone_numbers for select to authenticated
  using (public.crm_can_access_business(business_id));
create policy "assigned staff create business phones" on public.business_phone_numbers for insert to authenticated
  with check (public.crm_can_access_business(business_id));
create policy "assigned staff update business phones" on public.business_phone_numbers for update to authenticated
  using (public.crm_can_access_business(business_id)) with check (public.crm_can_access_business(business_id));

drop policy if exists "staff can manage follow ups" on public.follow_ups;
create policy "assigned staff read follow ups" on public.follow_ups for select to authenticated
  using (public.crm_can_access_lead(lead_id));
create policy "assigned staff create follow ups" on public.follow_ups for insert to authenticated
  with check (public.crm_can_access_lead(lead_id));
create policy "assigned staff update follow ups" on public.follow_ups for update to authenticated
  using (public.crm_can_access_lead(lead_id)) with check (public.crm_can_access_lead(lead_id));

drop policy if exists "staff can manage lead imports" on public.lead_imports;
create policy "managers read imports" on public.lead_imports for select to authenticated using (public.is_manager());
drop policy if exists "staff can manage lead import rows" on public.lead_import_rows;
create policy "managers read import rows" on public.lead_import_rows for select to authenticated using (public.is_manager());
drop policy if exists "staff can read business phone consent events" on public.business_phone_consent_events;
create policy "assigned staff read phone consent events" on public.business_phone_consent_events
  for select to authenticated using (public.crm_can_access_business(business_id));
drop policy if exists "staff read customer contacts" on public.customer_contacts;
create policy "assigned staff read customer contacts" on public.customer_contacts for select to authenticated
  using (public.crm_can_access_business(business_id));

-- The original atomic profile procedures predate ownership. Keep them callable
-- only through these wrappers so IDs cannot be used to edit another customer.
revoke execute on function public.crm_save_business_profile(uuid,jsonb,jsonb),
  public.crm_archive_business_profile(uuid) from authenticated;
create or replace function public.crm_save_owned_business_profile(
  p_business_id uuid, p_profile jsonb, p_phones jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_business_id is not null and not public.crm_can_access_business(p_business_id) then
    raise exception 'Business access required' using errcode = '42501';
  end if;
  return public.crm_save_business_profile(p_business_id,p_profile,p_phones);
end $$;
create or replace function public.crm_archive_owned_business_profile(p_business_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.crm_can_access_business(p_business_id) then
    raise exception 'Business access required' using errcode = '42501';
  end if;
  perform public.crm_archive_business_profile(p_business_id);
end $$;
revoke all on function public.crm_save_owned_business_profile(uuid,jsonb,jsonb),
  public.crm_archive_owned_business_profile(uuid) from public;
grant execute on function public.crm_save_owned_business_profile(uuid,jsonb,jsonb),
  public.crm_archive_owned_business_profile(uuid) to authenticated;
