-- Normalize and reserve business phones server-side, link every phone to an
-- owned lead, and make first-save consent plus its evidence event atomic.
-- The existing global business_phone_numbers unique index remains the final
-- concurrency guard. No historical consent is introduced by this migration.

do $preflight$
begin
  if to_regprocedure('public.crm_save_business_profile(uuid,jsonb,jsonb)') is null
    or to_regprocedure('public.crm_save_owned_business_profile(uuid,jsonb,jsonb)') is null
    or to_regprocedure('public.crm_set_business_phone_consent(uuid,boolean,boolean,text)') is null
    or to_regprocedure('public.crm_manual_call_eligibility(text,timestamptz)') is null
    or to_regclass('public.business_phone_consent_events') is null then
    raise exception 'Business profile, consent, audit, and manual eligibility objects are required';
  end if;
end $preflight$;

create or replace function public.crm_normalize_business_phone(p_raw text)
returns text language plpgsql immutable set search_path = pg_catalog as $$
declare
  v_raw text := trim(coalesce(p_raw,''));
  v_compact text;
  v_digits text;
begin
  if v_raw = '' or length(v_raw) > 40 then return null; end if;
  v_raw := regexp_replace(v_raw,'(extension|ext|x)\s*[0-9]+.*$','','i');
  v_compact := regexp_replace(v_raw,'[^0-9+]','','g');
  v_digits := regexp_replace(v_compact,'^\+','');
  if left(v_digits,4) = '0091' then
    v_digits := substr(v_digits,5);
  elsif left(v_digits,2) = '91' and length(v_digits) = 12 then
    v_digits := substr(v_digits,3);
  elsif left(v_digits,1) = '0' and length(v_digits) = 11 then
    v_digits := substr(v_digits,2);
  end if;
  if v_digits ~ '^[6-9][0-9]{9}$' then return '+91' || v_digits; end if;
  if v_compact ~ '^\+[1-9][0-9]{7,14}$' then return v_compact; end if;
  return null;
end $$;
revoke all on function public.crm_normalize_business_phone(text) from public, anon, authenticated;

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

  -- Lock all submitted numbers in stable order. The unique index remains the
  -- final guard against writers that do not use these CRM procedures.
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
        raise exception 'This phone number is already assigned to an active business.' using errcode='23505';
      else
        raise exception 'This phone number is retained on an archived business and cannot be reused.' using errcode='23505';
      end if;
    end if;

    -- Protect standalone contacts, including the dedicated test-number lead,
    -- and legacy business leads that predate business_phone_numbers.
    select l.business_id,b.deleted_at into v_conflict_business,v_deleted_at
    from public.leads l
    left join public.business_profiles b on b.id=l.business_id
    where l.phone=v_normalized
      and (l.business_id is null or l.business_id is distinct from p_business_id)
    order by b.deleted_at nulls first,l.created_at limit 1;
    if found then
      if v_conflict_business is null then
        raise exception 'This phone number is already assigned to an existing CRM lead.' using errcode='23505';
      elsif v_deleted_at is null then
        raise exception 'This phone number is already assigned to an active business.' using errcode='23505';
      else
        raise exception 'This phone number is retained on an archived business and cannot be reused.' using errcode='23505';
      end if;
    end if;
  end loop;
  return v_prepared;
end $$;
revoke all on function public.crm_prepare_business_phones(uuid,jsonb) from public, anon, authenticated;

-- Every table write is normalized and checked too, including import writes.
create or replace function public.crm_guard_business_phone_write()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_normalized text;
  v_deleted_at timestamptz;
  v_conflict_business uuid;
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
      raise exception 'This phone number is already assigned to an active business.' using errcode='23505';
    else
      raise exception 'This phone number is retained on an archived business and cannot be reused.' using errcode='23505';
    end if;
  end if;

  select l.business_id,b.deleted_at into v_conflict_business,v_deleted_at
  from public.leads l left join public.business_profiles b on b.id=l.business_id
  where l.phone=v_normalized
    and (l.business_id is null or l.business_id is distinct from new.business_id)
  order by b.deleted_at nulls first,l.created_at limit 1;
  if found then
    if v_conflict_business is null then
      raise exception 'This phone number is already assigned to an existing CRM lead.' using errcode='23505';
    elsif v_deleted_at is null then
      raise exception 'This phone number is already assigned to an active business.' using errcode='23505';
    else
      raise exception 'This phone number is retained on an archived business and cannot be reused.' using errcode='23505';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.crm_guard_business_phone_write() from public, anon, authenticated;
drop trigger if exists crm_guard_business_phone_write on public.business_phone_numbers;
create trigger crm_guard_business_phone_write
before insert or update of phone_raw,phone_normalized on public.business_phone_numbers
for each row execute function public.crm_guard_business_phone_write();

drop trigger if exists crm_ensure_business_phone_lead on public.business_phone_numbers;

-- Link after the profile RPC has selected and updated its primary lead. This
-- avoids reassigning a secondary lead to the primary phone during that save.
create or replace function public.crm_link_missing_business_phone_leads(p_business_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_phone public.business_phone_numbers%rowtype;
  v_business public.business_profiles%rowtype;
  v_owner_id uuid;
  v_has_existing_evidence boolean;
begin
  select * into v_business from public.business_profiles where id=p_business_id;
  if not found or v_business.deleted_at is not null then return; end if;
  for v_phone in
    select n.* from public.business_phone_numbers n
    where n.business_id=p_business_id and not exists(
      select 1 from public.leads l where l.business_id=p_business_id and l.phone=n.phone_normalized)
    order by n.is_primary desc,n.id
  loop
    if not public.is_manager() and auth.uid() is not null then
      v_owner_id := auth.uid();
    else
      select owner_id into v_owner_id from public.leads
        where business_id=p_business_id and owner_id is not null order by created_at,id limit 1;
      v_owner_id := coalesce(v_owner_id,v_business.created_by);
    end if;
    if v_owner_id is null then raise exception 'A staff owner is required before a business phone can be linked'; end if;
    v_has_existing_evidence := v_phone.consented_to_call and v_phone.consented_at is not null
      and length(trim(coalesce(v_phone.consent_source,'')))>=5
      and not v_phone.do_not_contact and v_phone.opted_out_at is null;
    insert into public.leads(business_id,owner_id,name,company,phone,source,notes,branch_name,
      country,state,district,city,area,category,consented_to_call,consented_at,consent_source,
      do_not_contact,opted_out_at)
    values(p_business_id,v_owner_id,v_business.company_name,v_business.company_name,
      v_phone.phone_normalized,v_business.source,v_business.notes,v_business.branch_name,
      v_business.country,v_business.state,v_business.district,v_business.city,v_business.area,
      v_business.category,v_has_existing_evidence,
      case when v_has_existing_evidence then v_phone.consented_at else null end,
      case when v_has_existing_evidence then v_phone.consent_source else null end,
      v_phone.do_not_contact,v_phone.opted_out_at);
  end loop;
end $$;
revoke all on function public.crm_link_missing_business_phone_leads(uuid) from public,anon,authenticated;

-- Keep consent evidence for both initial opt-in and later consent/DNC changes.
alter table public.business_phone_consent_events alter column phone_before drop not null;
create or replace function public.log_business_phone_consent_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op='INSERT' then
    if new.consented_to_call or new.do_not_contact then
      insert into public.business_phone_consent_events
        (business_id,business_phone_id,phone_before,phone_after,previous_consented,consented,
         previous_do_not_contact,do_not_contact,source,changed_by)
      values(new.business_id,new.id,null,new.phone_normalized,false,new.consented_to_call,
        false,new.do_not_contact,coalesce(nullif(new.consent_source,''),'Initial phone status'),auth.uid());
    end if;
  elsif old.consented_to_call is distinct from new.consented_to_call
     or old.do_not_contact is distinct from new.do_not_contact
     or old.phone_normalized is distinct from new.phone_normalized
     or old.consent_source is distinct from new.consent_source then
    insert into public.business_phone_consent_events
      (business_id,business_phone_id,phone_before,phone_after,previous_consented,consented,
       previous_do_not_contact,do_not_contact,source,changed_by)
    values(new.business_id,new.id,old.phone_normalized,new.phone_normalized,
      old.consented_to_call,new.consented_to_call,old.do_not_contact,new.do_not_contact,
      coalesce(nullif(new.consent_source,''),'Profile update'),auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists business_phone_consent_change on public.business_phone_numbers;
create trigger business_phone_consent_change
after insert or update on public.business_phone_numbers
for each row execute function public.log_business_phone_consent_change();

-- Backfill missing phone-to-lead links without changing phone consent or DNC.
-- Consent is copied only when the phone already has complete evidence; no
-- historical phone is granted consent by this migration.
do $backfill$
declare
  v_phone public.business_phone_numbers%rowtype;
  v_business public.business_profiles%rowtype;
  v_owner_id uuid;
  v_has_existing_evidence boolean;
begin
  for v_phone in
    select n.* from public.business_phone_numbers n
    join public.business_profiles b on b.id=n.business_id
    where b.deleted_at is null and not exists(
      select 1 from public.leads l where l.business_id=n.business_id and l.phone=n.phone_normalized)
    order by n.business_id,n.is_primary desc,n.id
  loop
    select * into v_business from public.business_profiles where id=v_phone.business_id;
    select owner_id into v_owner_id from public.leads
      where business_id=v_phone.business_id and owner_id is not null
      order by created_at,id limit 1;
    v_owner_id := coalesce(v_owner_id,v_business.created_by);
    if v_owner_id is null then continue; end if;
    v_has_existing_evidence := v_phone.consented_to_call
      and v_phone.consented_at is not null
      and length(trim(coalesce(v_phone.consent_source,''))) >= 5
      and not v_phone.do_not_contact and v_phone.opted_out_at is null;
    insert into public.leads(business_id,owner_id,name,company,phone,source,notes,branch_name,
      country,state,district,city,area,category,consented_to_call,consented_at,consent_source,
      do_not_contact,opted_out_at)
    values(v_phone.business_id,v_owner_id,v_business.company_name,v_business.company_name,
      v_phone.phone_normalized,v_business.source,v_business.notes,v_business.branch_name,
      v_business.country,v_business.state,v_business.district,v_business.city,v_business.area,
      v_business.category,v_has_existing_evidence,
      case when v_has_existing_evidence then v_phone.consented_at else null end,
      case when v_has_existing_evidence then v_phone.consent_source else null end,
      v_phone.do_not_contact,v_phone.opted_out_at);
  end loop;
end $backfill$;

-- Import keeps its manager-only review behavior, but uses the same server
-- normalizer, number locks, standalone-contact protection, and phone links.
create or replace function public.crm_import_business_dataset(
  p_rows jsonb,p_summary jsonb,p_mapping jsonb,p_file_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_import_id uuid;
  v_row jsonb;
  v_phone jsonb;
  v_existing uuid;
  v_existing_standalone boolean;
  v_business_id uuid;
  v_phone_text text;
  v_raw text;
  v_status text;
  v_company text;
  v_imported integer := 0;
  v_duplicates integer := 0;
  v_row_number integer;
  v_primary boolean;
  v_seen_numbers text[];
  v_has_phone boolean;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode='42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>500 then
    raise exception 'Import must contain at most 500 parsed rows';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('vaiket:customer-import',0));
  insert into public.lead_imports(file_name,source,header_row,column_mapping,status,total_rows,
    parsed_rows,valid_rows,duplicate_rows,missing_phone_rows,malformed_rows,created_by)
  values(left(coalesce(nullif(trim(p_file_name),''),'browser import'),255),'CSV/Excel',
    (p_summary->>'headerRow')::integer,coalesce(p_mapping,'{}'::jsonb),'importing',
    coalesce((p_summary->>'totalPhysicalRows')::integer,0),coalesce((p_summary->>'parsed')::integer,0),
    coalesce((p_summary->>'valid')::integer,0),coalesce((p_summary->>'duplicates')::integer,0),
    coalesce((p_summary->>'missingPhone')::integer,0),coalesce((p_summary->>'malformed')::integer,0),auth.uid())
  returning id into v_import_id;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_row_number := (v_row->>'rowNumber')::integer;
    v_company := trim(coalesce(v_row->>'company',''));
    v_status := coalesce(v_row->>'status','malformed');
    if v_row_number is null or v_company='' or length(v_company)>200 then v_status := 'malformed'; end if;
    if v_status in ('malformed','duplicate') then
      insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,issue_messages)
      values(v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,v_status,
        coalesce(v_row->'issues','[]'::jsonb));
      if v_status='duplicate' then v_duplicates := v_duplicates+1; end if;
      continue;
    end if;
    if v_status not in ('valid','missing_phone') then raise exception 'Invalid import row status'; end if;

    -- Acquire phone locks in stable order before reading or inserting any of
    -- this row's phone records, matching the manual-save lock order.
    for v_phone_text in
      select distinct public.crm_normalize_business_phone(coalesce(value->>'raw',value->>'normalized','')) as normalized
      from jsonb_array_elements(coalesce(v_row->'phones','[]'::jsonb))
      where coalesce((value->>'valid')::boolean,false)
      order by normalized
    loop
      if v_phone_text is not null then
        perform pg_advisory_xact_lock(hashtextextended('vaiket:business-phone:'||v_phone_text,0));
      end if;
    end loop;
    v_existing := null;
    v_existing_standalone := false;
    for v_phone in select value from jsonb_array_elements(coalesce(v_row->'phones','[]'::jsonb)) loop
      if not coalesce((v_phone->>'valid')::boolean,false) then continue; end if;
      v_raw := coalesce(v_phone->>'raw',v_phone->>'normalized','');
      v_phone_text := public.crm_normalize_business_phone(v_raw);
      if v_phone_text is null or v_phone_text is distinct from v_phone->>'normalized' then
        raise exception 'Invalid or mismatched normalized phone in import row %',v_row_number;
      end if;
      select business_id into v_existing from public.business_phone_numbers
        where phone_normalized=v_phone_text limit 1;
      if v_existing is not null then exit; end if;
      select business_id into v_existing from public.leads where phone=v_phone_text
        order by created_at limit 1;
      if found then
        v_existing_standalone := v_existing is null;
        exit;
      end if;
    end loop;
    if v_existing is null and not v_existing_standalone then
      select id into v_existing from public.business_profiles
        where deleted_at is null and lower(trim(company_name))=lower(v_company)
          and lower(trim(city))=lower(trim(coalesce(v_row->>'city','')))
        order by created_at limit 1;
    end if;
    if v_existing is not null or v_existing_standalone then
      insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,
        issue_messages,duplicate_of)
      values(v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,'duplicate',
        jsonb_build_array(case when v_existing_standalone
          then 'Existing standalone CRM phone requires manual review'
          else 'Existing business or phone requires manual merge review' end),v_existing);
      if v_existing is not null then
        insert into public.identity_merge_candidates(target_business_id,import_id,match_reason)
          values(v_existing,v_import_id,'import_phone_or_name_city');
      end if;
      v_duplicates := v_duplicates+1;
      continue;
    end if;

    insert into public.business_profiles(company_name,branch_name,area,city,district,state,country,
      category,website,notes,source,raw_data,created_by,created_by_import_id)
    values(v_company,coalesce(v_row->>'branch',''),coalesce(v_row->>'area',''),coalesce(v_row->>'city',''),
      coalesce(v_row->>'district',''),coalesce(v_row->>'state',''),coalesce(nullif(v_row->>'country',''),'India'),
      coalesce(v_row->>'category',''),nullif(v_row->>'website',''),coalesce(v_row->>'notes',''),
      'CSV/Excel import',coalesce(v_row->'raw','{}'::jsonb),auth.uid(),v_import_id)
    returning id into v_business_id;
    v_primary := true;
    v_has_phone := false;
    v_seen_numbers := '{}'::text[];
    for v_phone in select value from jsonb_array_elements(coalesce(v_row->'phones','[]'::jsonb)) loop
      if not coalesce((v_phone->>'valid')::boolean,false) then continue; end if;
      v_raw := coalesce(v_phone->>'raw',v_phone->>'normalized','');
      v_phone_text := public.crm_normalize_business_phone(v_raw);
      if v_phone_text is null or v_phone_text is distinct from v_phone->>'normalized' then
        raise exception 'Invalid or mismatched normalized phone in import row %',v_row_number;
      end if;
      if v_phone_text=any(v_seen_numbers) then continue; end if;
      v_seen_numbers := array_append(v_seen_numbers,v_phone_text);
      v_has_phone := true;
      insert into public.business_phone_numbers(business_id,phone_raw,phone_normalized,is_primary,source,raw_data)
        values(v_business_id,v_raw,v_phone_text,v_primary,'CSV/Excel import',coalesce(v_row->'raw','{}'::jsonb));
      v_primary := false;
    end loop;
    -- Create the primary link exactly once. The helper below adds the
    -- secondary links; missing-phone rows retain a null-phone lead.
    if not v_has_phone then
      insert into public.leads(business_id,owner_id,name,company,phone,source,notes,country,state,
        district,city,area,category,raw_data)
      values(v_business_id,auth.uid(),v_company,v_company,null,'CSV/Excel import',coalesce(v_row->>'notes',''),
        coalesce(nullif(v_row->>'country',''),'India'),coalesce(v_row->>'state',''),coalesce(v_row->>'district',''),
        coalesce(v_row->>'city',''),coalesce(v_row->>'area',''),coalesce(v_row->>'category',''),coalesce(v_row->'raw','{}'::jsonb));
    else
      select phone_normalized into v_phone_text from public.business_phone_numbers
        where business_id=v_business_id and is_primary limit 1;
      insert into public.leads(business_id,owner_id,name,company,phone,source,notes,country,state,
        district,city,area,category,raw_data)
      values(v_business_id,auth.uid(),v_company,v_company,v_phone_text,'CSV/Excel import',coalesce(v_row->>'notes',''),
        coalesce(nullif(v_row->>'country',''),'India'),coalesce(v_row->>'state',''),coalesce(v_row->>'district',''),
        coalesce(v_row->>'city',''),coalesce(v_row->>'area',''),coalesce(v_row->>'category',''),coalesce(v_row->'raw','{}'::jsonb));
    end if;
    perform public.crm_link_missing_business_phone_leads(v_business_id);
    insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,issue_messages,business_id)
      values(v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,'imported',
        coalesce(v_row->'issues','[]'::jsonb),v_business_id);
    v_imported := v_imported+1;
  end loop;
  update public.lead_imports set status='completed',imported_rows=v_imported,
    duplicate_rows=v_duplicates,completed_at=now() where id=v_import_id;
  return jsonb_build_object('importId',v_import_id,'imported',v_imported,'duplicates',v_duplicates);
end $$;
revoke all on function public.crm_import_business_dataset(jsonb,jsonb,jsonb,text) from public;
grant execute on function public.crm_import_business_dataset(jsonb,jsonb,jsonb,text) to authenticated;

-- The client uses this transaction for profile, consent, evidence, and status.
create or replace function public.crm_save_owned_business_profile_with_eligibility(
  p_business_id uuid,p_profile jsonb,p_phones jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_phones jsonb;
  v_id uuid;
  v_phone jsonb;
  v_phone_id uuid;
  v_eligibility jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode='42501'; end if;
  if p_business_id is not null and not public.crm_can_access_business(p_business_id) then
    raise exception 'Business access required' using errcode='42501';
  end if;
  v_phones := public.crm_prepare_business_phones(p_business_id,p_phones);
  v_id := public.crm_save_business_profile(p_business_id,p_profile,v_phones);
  perform public.crm_link_missing_business_phone_leads(v_id);
  for v_phone in select value from jsonb_array_elements(v_phones) loop
    if coalesce((v_phone->>'consented_to_call')::boolean,false)
       and nullif(v_phone->>'id','') is null then
      select id into v_phone_id from public.business_phone_numbers
        where business_id=v_id and phone_normalized=v_phone->>'phone_normalized';
      if v_phone_id is null then raise exception 'Saved phone could not be linked for consent'; end if;
      perform public.crm_set_business_phone_consent(v_phone_id,true,false,v_phone->>'consent_source');
    end if;
  end loop;
  if exists(select 1 from public.business_phone_numbers n where n.business_id=v_id
      and not exists(select 1 from public.leads l where l.business_id=v_id and l.phone=n.phone_normalized)) then
    raise exception 'Every business phone must have an owned lead before it can be saved';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'phone',n.phone_normalized,
      'eligible',(e.result->>'eligible')::boolean,
      'reason',e.result->>'reason') order by n.is_primary desc,n.phone_normalized),'[]'::jsonb)
    into v_eligibility
    from public.business_phone_numbers n
    cross join lateral (select public.crm_manual_call_eligibility(n.phone_normalized,now()) as result) e
    where n.business_id=v_id;
  return jsonb_build_object('businessId',v_id,'phones',v_eligibility);
end $$;

-- Preserve the old RPC result shape while applying the same validation and
-- atomic consent behavior for any existing client callers.
create or replace function public.crm_save_owned_business_profile(
  p_business_id uuid,p_profile jsonb,p_phones jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_result jsonb;
begin
  v_result := public.crm_save_owned_business_profile_with_eligibility(p_business_id,p_profile,p_phones);
  return (v_result->>'businessId')::uuid;
end $$;
revoke all on function public.crm_save_owned_business_profile_with_eligibility(uuid,jsonb,jsonb) from public,anon;
grant execute on function public.crm_save_owned_business_profile_with_eligibility(uuid,jsonb,jsonb) to authenticated;
revoke all on function public.crm_save_owned_business_profile(uuid,jsonb,jsonb) from public,anon;
grant execute on function public.crm_save_owned_business_profile(uuid,jsonb,jsonb) to authenticated;

-- Separate consent/DNC decisions into distinct eligibility reasons so the
-- post-save result explains the actual block while preserving all other rules.
create or replace function public.crm_call_eligibility(p_phone text,p_at timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_lead public.leads%rowtype;
  v_phone public.business_phone_numbers%rowtype;
  v_archived timestamptz;
  v_local time;
  v_reason text := 'eligible';
begin
  if not public.is_staff() and auth.role()<>'service_role' then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then v_reason := 'invalid_phone'; end if;
  if v_reason='eligible' then
    select * into v_phone from public.business_phone_numbers where phone_normalized=p_phone;
    select * into v_lead from public.leads where phone=p_phone
      order by case when business_id=v_phone.business_id then 0 else 1 end,created_at limit 1;
    if v_lead.id is null then v_reason := 'lead_missing';
    elsif not public.is_manager() and auth.role()<>'service_role'
      and v_lead.owner_id is distinct from auth.uid() then v_reason := 'lead_forbidden';
    elsif v_phone.id is not null and v_lead.business_id is distinct from v_phone.business_id then
      v_reason := 'identity_mismatch';
    elsif v_phone.id is not null then
      select deleted_at into v_archived from public.business_profiles where id=v_phone.business_id;
      if v_archived is not null then v_reason := 'business_archived'; end if;
    end if;
  end if;
  if v_reason='eligible' and v_lead.do_not_contact then v_reason := 'lead_do_not_contact'; end if;
  if v_reason='eligible' and v_lead.opted_out_at is not null then v_reason := 'lead_opted_out'; end if;
  if v_reason='eligible' and (not v_lead.consented_to_call or v_lead.consented_at is null
      or length(trim(coalesce(v_lead.consent_source,'')))<5) then v_reason := 'lead_consent_missing'; end if;
  if v_reason='eligible' and v_phone.id is not null and v_phone.do_not_contact then
    v_reason := 'phone_do_not_contact';
  end if;
  if v_reason='eligible' and v_phone.id is not null and v_phone.opted_out_at is not null then
    v_reason := 'phone_opted_out';
  end if;
  if v_reason='eligible' and v_phone.id is not null and
      (not v_phone.consented_to_call or v_phone.consented_at is null
       or length(trim(coalesce(v_phone.consent_source,'')))<5) then
    v_reason := 'phone_consent_missing';
  end if;
  if v_reason='eligible' then
    v_local := (p_at at time zone v_lead.contact_timezone)::time;
    if v_local<v_lead.contact_start_local or v_local>=v_lead.contact_end_local then
      v_reason := 'outside_contact_hours';
    end if;
  end if;
  if v_reason='eligible' and v_phone.id is not null then
    v_local := (p_at at time zone v_phone.contact_timezone)::time;
    if v_local<v_phone.contact_start_local or v_local>=v_phone.contact_end_local then
      v_reason := 'outside_phone_contact_hours';
    elsif v_phone.cooldown_until>p_at then v_reason := 'cooldown';
    elsif v_phone.retry_count>=3 then v_reason := 'retry_limit'; end if;
  end if;
  if v_reason='eligible' and (select count(*) from public.call_history
      where lead_id=v_lead.id and started_at>=p_at-interval '24 hours')>=3 then
    v_reason := 'daily_attempt_limit';
  end if;
  if v_reason='eligible' and exists(select 1 from public.call_history
      where lead_id=v_lead.id and started_at>=p_at-interval '15 minutes') then
    v_reason := 'recent_attempt_cooldown';
  end if;
  return jsonb_build_object('eligible',v_reason='eligible','reason',v_reason,
    'leadId',v_lead.id,'businessPhoneId',v_phone.id);
end $$;
revoke all on function public.crm_call_eligibility(text,timestamptz) from public,anon;
grant execute on function public.crm_call_eligibility(text,timestamptz) to authenticated,service_role;

\n