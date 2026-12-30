-- Link an authorized standalone CRM lead in place when its phone is added to a
-- business. Keeping the lead row preserves ownership, call history, recordings,
-- consent evidence, and all references to the existing lead ID.

do $preflight$
begin
  if to_regprocedure('public.crm_prepare_business_phones(uuid,jsonb)') is null
    or to_regprocedure('public.crm_guard_business_phone_write()') is null
    or to_regprocedure('public.crm_list_businesses(text,text,text,text,integer,integer)') is null
    or to_regprocedure('public.crm_normalize_business_phone(text)') is null
    or to_regclass('public.business_phone_consent_events') is null then
    raise exception 'Add Business phone integrity migration must be installed first';
  end if;
  if not exists (select 1 from pg_indexes where schemaname='public'
      and tablename='business_phone_numbers'
      and indexname='business_phone_normalized_unique_idx'
      and indexdef ilike 'CREATE UNIQUE INDEX%') then
    raise exception 'Global business phone uniqueness constraint is required';
  end if;
end $preflight$;

create or replace function public.crm_prepare_business_phones(p_business_id uuid,p_phones jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_raw text;
  v_normalized text;
  v_phone_id uuid;
  v_seen text[] := '{}'::text[];
  v_deleted_at timestamptz;
  v_conflict_business uuid;
  v_source text;
  v_standalone_count integer;
  v_standalone_owner uuid;
begin
  if jsonb_typeof(p_phones) is distinct from 'array' or jsonb_array_length(p_phones) > 20 then
    raise exception 'Invalid business phone list';
  end if;
  for v_item in select value from jsonb_array_elements(p_phones) loop
    v_raw := trim(coalesce(v_item->>'phone_raw',''));
    v_normalized := public.crm_normalize_business_phone(v_raw);
    if v_normalized is null then raise exception 'Enter a valid phone number in E.164 or Indian format'; end if;
    if v_normalized = any(v_seen) then raise exception 'A phone number appears more than once'; end if;
    v_seen := array_append(v_seen,v_normalized);
    v_phone_id := nullif(v_item->>'id','')::uuid;
    if coalesce((v_item->>'consented_to_call')::boolean,false) then
      if v_phone_id is not null then
        raise exception 'Use Manage consent to change consent for an existing phone';
      end if;
      v_source := trim(coalesce(v_item->>'consent_source',''));
      if length(v_source) < 5 or length(v_source) > 300 then
        raise exception 'Consent evidence must be between 5 and 300 characters';
      end if;
    end if;
    v_prepared := v_prepared || jsonb_build_array(
      (v_item - 'phone_normalized') || jsonb_build_object('phone_normalized',v_normalized));
  end loop;

  for v_normalized in
    select distinct value->>'phone_normalized'
    from jsonb_array_elements(v_prepared) order by value->>'phone_normalized'
  loop
    perform pg_advisory_xact_lock(hashtextextended('vaiket:business-phone:' || v_normalized,0));
  end loop;

  for v_item in select value from jsonb_array_elements(v_prepared) loop
    v_normalized := v_item->>'phone_normalized';
    v_phone_id := nullif(v_item->>'id','')::uuid;
    select b.id,b.deleted_at into v_conflict_business,v_deleted_at
    from public.business_phone_numbers n
    join public.business_profiles b on b.id=n.business_id
    where n.phone_normalized=v_normalized and n.id is distinct from v_phone_id
    order by b.deleted_at nulls first limit 1;
    if v_conflict_business is not null then
      if v_deleted_at is null then
        raise exception 'Phone number % is already assigned to an active business.',v_normalized using errcode='23505';
      else
        raise exception 'Phone number % is retained on an archived business and cannot be reused.',v_normalized using errcode='23505';
      end if;
    end if;

    -- A lead already linked to a different business is a real identity
    -- collision. It is never reassigned or merged by Add Business.
    select l.business_id,b.deleted_at into v_conflict_business,v_deleted_at
    from public.leads l
    left join public.business_profiles b on b.id=l.business_id
    where l.phone=v_normalized and l.business_id is not null
      and l.business_id is distinct from p_business_id
    order by b.deleted_at nulls first,l.created_at limit 1;
    if found then
      if v_deleted_at is null then
        raise exception 'Phone number % already belongs to another active business.',v_normalized using errcode='23505';
      else
        raise exception 'Phone number % belongs to an archived business and cannot be reused.',v_normalized using errcode='23505';
      end if;
    end if;

    select count(*) into v_standalone_count from public.leads
      where phone=v_normalized and business_id is null;
    if v_standalone_count > 1 then
      raise exception 'Phone number % is linked to multiple standalone CRM leads; ask a manager to review duplicates.',v_normalized using errcode='23505';
    elsif v_standalone_count = 1 then
      if v_phone_id is not null then
        raise exception 'Phone number % belongs to a standalone CRM lead; add it as a new phone to preserve its history.',v_normalized using errcode='23505';
      end if;
      select owner_id into v_standalone_owner from public.leads
        where phone=v_normalized and business_id is null limit 1;
      if not public.is_manager() and v_standalone_owner is distinct from auth.uid() then
        raise exception 'Phone number % is assigned to a CRM lead owned by another staff member.',v_normalized using errcode='23505';
      end if;
      if p_business_id is not null and exists(select 1 from public.leads
          where phone=v_normalized and business_id=p_business_id) then
        raise exception 'Phone number % has multiple existing CRM leads and requires manager review.',v_normalized using errcode='23505';
      end if;
    end if;
  end loop;
  return v_prepared;
end $$;

create or replace function public.crm_guard_business_phone_write()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_normalized text;
  v_deleted_at timestamptz;
  v_conflict_business uuid;
  v_standalone public.leads%rowtype;
  v_standalone_count integer;
begin
  v_normalized := public.crm_normalize_business_phone(new.phone_raw);
  if v_normalized is null then raise exception 'Enter a valid phone number in E.164 or Indian format'; end if;
  if new.phone_normalized is distinct from v_normalized then
    raise exception 'Phone number normalization did not match the submitted number';
  end if;
  new.phone_normalized := v_normalized;
  perform pg_advisory_xact_lock(hashtextextended('vaiket:business-phone:' || v_normalized,0));

  select b.id,b.deleted_at into v_conflict_business,v_deleted_at
  from public.business_phone_numbers n
  join public.business_profiles b on b.id=n.business_id
  where n.phone_normalized=v_normalized and n.id is distinct from new.id
  order by b.deleted_at nulls first limit 1;
  if v_conflict_business is not null then
    if v_deleted_at is null then
      raise exception 'Phone number % is already assigned to an active business.',v_normalized using errcode='23505';
    else
      raise exception 'Phone number % is retained on an archived business and cannot be reused.',v_normalized using errcode='23505';
    end if;
  end if;

  select l.business_id,b.deleted_at into v_conflict_business,v_deleted_at
  from public.leads l left join public.business_profiles b on b.id=l.business_id
  where l.phone=v_normalized and l.business_id is not null
    and l.business_id is distinct from new.business_id
  order by b.deleted_at nulls first,l.created_at limit 1;
  if found then
    if v_deleted_at is null then
      raise exception 'Phone number % already belongs to another active business.',v_normalized using errcode='23505';
    else
      raise exception 'Phone number % belongs to an archived business and cannot be reused.',v_normalized using errcode='23505';
    end if;
  end if;

  select count(*) into v_standalone_count from public.leads
    where phone=v_normalized and business_id is null;
  if v_standalone_count > 1 then
    raise exception 'Phone number % is linked to multiple standalone CRM leads; ask a manager to review duplicates.',v_normalized using errcode='23505';
  elsif v_standalone_count = 1 then
    if tg_op <> 'INSERT' then
      raise exception 'Phone number % belongs to a standalone CRM lead; add it as a new phone to preserve its history.',v_normalized using errcode='23505';
    end if;
    select * into v_standalone from public.leads
      where phone=v_normalized and business_id is null for update;
    if not public.is_manager() and v_standalone.owner_id is distinct from auth.uid() then
      raise exception 'Phone number % is assigned to a CRM lead owned by another staff member.',v_normalized using errcode='23505';
    end if;
    if exists(select 1 from public.leads where phone=v_normalized and business_id=new.business_id) then
      raise exception 'Phone number % has multiple existing CRM leads and requires manager review.',v_normalized using errcode='23505';
    end if;
    new.consented_to_call := v_standalone.consented_to_call;
    new.consented_at := v_standalone.consented_at;
    new.consent_source := v_standalone.consent_source;
    new.do_not_contact := v_standalone.do_not_contact;
    new.opted_out_at := v_standalone.opted_out_at;
    new.contact_timezone := v_standalone.contact_timezone;
    new.contact_start_local := v_standalone.contact_start_local;
    new.contact_end_local := v_standalone.contact_end_local;
  end if;
  return new;
end $$;

create or replace function public.crm_link_authorized_standalone_lead()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lead_id uuid;
  v_owner_id uuid;
begin
  select id,owner_id into v_lead_id,v_owner_id from public.leads
    where phone=new.phone_normalized and business_id is null for update;
  if not found then return new; end if;
  if not public.is_manager() and v_owner_id is distinct from auth.uid() then
    raise exception 'Phone number % is assigned to a CRM lead owned by another staff member.',new.phone_normalized using errcode='23505';
  end if;
  update public.leads set business_id=new.business_id
    where id=v_lead_id and business_id is null;
  if not found then
    raise exception 'Standalone CRM lead changed while its phone was being linked; retry the save.' using errcode='40001';
  end if;
  return new;
end $$;
revoke all on function public.crm_link_authorized_standalone_lead() from public,anon,authenticated;
drop trigger if exists crm_link_authorized_standalone_lead on public.business_phone_numbers;
create trigger crm_link_authorized_standalone_lead
after insert on public.business_phone_numbers
for each row execute function public.crm_link_authorized_standalone_lead();

create or replace function public.crm_list_businesses(
  p_query text default '', p_city text default '', p_category text default '',
  p_phone_filter text default 'all', p_page integer default 1, p_page_size integer default 25)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with accessible as (
    select b.* from public.business_profiles b
    where b.deleted_at is null and public.is_staff()
      and (public.is_manager() or exists (select 1 from public.leads l
        where l.business_id = b.id and l.owner_id = auth.uid()))
  ), filtered as (
    select b.* from accessible b where
      (coalesce(p_query,'') = '' or b.company_name ilike '%' || p_query || '%'
        or b.branch_name ilike '%' || p_query || '%' or b.area ilike '%' || p_query || '%'
        or b.city ilike '%' || p_query || '%' or b.category ilike '%' || p_query || '%'
        or b.website ilike '%' || p_query || '%' or b.notes ilike '%' || p_query || '%'
        or exists (select 1 from public.business_phone_numbers n
          where n.business_id = b.id and n.phone_normalized ilike '%' || p_query || '%')
        or exists (select 1 from public.leads l
          where l.business_id = b.id and l.phone ilike '%' || p_query || '%'))
      and (coalesce(p_city,'') = '' or b.city = p_city)
      and (coalesce(p_category,'') = '' or b.category = p_category)
      and (p_phone_filter = 'all'
        or (p_phone_filter = 'has' and exists (select 1 from public.business_phone_numbers n where n.business_id = b.id))
        or (p_phone_filter = 'missing' and not exists (select 1 from public.business_phone_numbers n where n.business_id = b.id)))
  ), page as (
    select * from filtered order by created_at desc, id desc
    limit greatest(1,least(coalesce(p_page_size,25),100))
    offset (greatest(1,coalesce(p_page,1))-1)*greatest(1,least(coalesce(p_page_size,25),100))
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('business_phone_numbers',
      coalesce((select jsonb_agg(to_jsonb(n) order by n.is_primary desc,n.created_at)
        from public.business_phone_numbers n where n.business_id = p.id),'[]'::jsonb))
      order by p.created_at desc,p.id desc) from page p),'[]'::jsonb),
    'total',(select count(*) from filtered),
    'cities',coalesce((select jsonb_agg(city order by city) from
      (select distinct city from accessible where city <> '') x),'[]'::jsonb),
    'categories',coalesce((select jsonb_agg(category order by category) from
      (select distinct category from accessible where category <> '') x),'[]'::jsonb)
  );
$$;
revoke all on function public.crm_list_businesses(text,text,text,text,integer,integer) from public;
grant execute on function public.crm_list_businesses(text,text,text,text,integer,integer) to authenticated;
