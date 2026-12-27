-- Customer identity foundations and transactional import/compensation.
create table if not exists public.customer_contacts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.business_profiles(id),
  lead_id uuid references public.leads(id) on delete set null,
  business_phone_id uuid references public.business_phone_numbers(id) on delete set null,
  display_name text not null,
  contact_role text not null default 'unknown',
  email text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customer_contacts_business_idx on public.customer_contacts(business_id, archived_at);
alter table public.customer_contacts enable row level security;
create policy "staff read customer contacts" on public.customer_contacts for select to authenticated using (public.is_staff());
create policy "managers write customer contacts" on public.customer_contacts for all to authenticated
  using (public.is_manager()) with check (public.is_manager());
grant select, insert, update on public.customer_contacts to authenticated;

create table if not exists public.identity_merge_candidates (
  id uuid primary key default gen_random_uuid(),
  source_business_id uuid references public.business_profiles(id) on delete set null,
  target_business_id uuid not null references public.business_profiles(id),
  import_id uuid references public.lead_imports(id) on delete set null,
  match_reason text not null,
  status text not null default 'pending' check (status in ('pending','rejected','approved')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists identity_merge_candidates_pending_idx on public.identity_merge_candidates(status, created_at);
alter table public.identity_merge_candidates enable row level security;
create policy "managers read merge candidates" on public.identity_merge_candidates for select to authenticated using (public.is_manager());
create policy "managers write merge candidates" on public.identity_merge_candidates for all to authenticated
  using (public.is_manager()) with check (public.is_manager());
grant select, insert, update on public.identity_merge_candidates to authenticated;

alter table public.business_profiles add column if not exists created_by_import_id uuid references public.lead_imports(id) on delete set null;
alter table public.lead_imports add column if not exists compensation_status text not null default 'none'
  check (compensation_status in ('none','completed','review_required'));

revoke insert, update, delete on public.lead_imports, public.lead_import_rows from authenticated;
revoke delete on public.business_profiles, public.business_phone_numbers from authenticated;

create or replace function public.crm_import_business_dataset(
  p_rows jsonb, p_summary jsonb, p_mapping jsonb, p_file_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_import_id uuid;
  v_row jsonb;
  v_phone jsonb;
  v_existing uuid;
  v_business_id uuid;
  v_lead_id uuid;
  v_phone_text text;
  v_status text;
  v_company text;
  v_imported integer := 0;
  v_duplicates integer := 0;
  v_row_number integer;
  v_primary boolean;
  v_seen_numbers text[];
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'Import must contain at most 500 parsed rows';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('vaiket:customer-import',0));
  insert into public.lead_imports(file_name,source,header_row,column_mapping,status,total_rows,
    parsed_rows,valid_rows,duplicate_rows,missing_phone_rows,malformed_rows,created_by)
  values (left(coalesce(nullif(trim(p_file_name),''),'browser import'),255),'CSV/Excel',
    (p_summary->>'headerRow')::integer,coalesce(p_mapping,'{}'::jsonb),'importing',
    coalesce((p_summary->>'totalPhysicalRows')::integer,0),
    coalesce((p_summary->>'parsed')::integer,0),coalesce((p_summary->>'valid')::integer,0),
    coalesce((p_summary->>'duplicates')::integer,0),coalesce((p_summary->>'missingPhone')::integer,0),
    coalesce((p_summary->>'malformed')::integer,0),auth.uid()) returning id into v_import_id;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_row_number := (v_row->>'rowNumber')::integer;
    v_company := trim(coalesce(v_row->>'company',''));
    v_status := coalesce(v_row->>'status','malformed');
    if v_row_number is null or v_company = '' or length(v_company) > 200 then
      v_status := 'malformed';
    end if;
    if v_status in ('malformed','duplicate') then
      insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,issue_messages)
        values (v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,v_status,
          coalesce(v_row->'issues','[]'::jsonb));
      if v_status = 'duplicate' then v_duplicates := v_duplicates + 1; end if;
      continue;
    end if;
    if v_status not in ('valid','missing_phone') then raise exception 'Invalid import row status'; end if;
    v_existing := null;
    for v_phone in select value from jsonb_array_elements(coalesce(v_row->'phones','[]'::jsonb)) loop
      v_phone_text := v_phone->>'normalized';
      if coalesce((v_phone->>'valid')::boolean,false) then
        if v_phone_text !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'Invalid normalized phone'; end if;
        select business_id into v_existing from public.business_phone_numbers where phone_normalized = v_phone_text;
        if v_existing is not null then exit; end if;
      end if;
    end loop;
    if v_existing is null then
      select id into v_existing from public.business_profiles
        where deleted_at is null and lower(trim(company_name)) = lower(v_company)
          and lower(trim(city)) = lower(trim(coalesce(v_row->>'city','')))
        order by created_at limit 1;
    end if;
    if v_existing is not null then
      insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,issue_messages,duplicate_of)
        values (v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,'duplicate',
          jsonb_build_array('Existing business or phone requires manual merge review'),v_existing);
      insert into public.identity_merge_candidates(target_business_id,import_id,match_reason)
        values (v_existing,v_import_id,'import_phone_or_name_city');
      v_duplicates := v_duplicates + 1;
      continue;
    end if;
    insert into public.business_profiles(company_name,branch_name,area,city,district,state,country,
      category,website,notes,source,raw_data,created_by,created_by_import_id)
    values (v_company,coalesce(v_row->>'branch',''),coalesce(v_row->>'area',''),
      coalesce(v_row->>'city',''),coalesce(v_row->>'district',''),coalesce(v_row->>'state',''),
      coalesce(nullif(v_row->>'country',''),'India'),coalesce(v_row->>'category',''),
      nullif(v_row->>'website',''),coalesce(v_row->>'notes',''),'CSV/Excel import',
      coalesce(v_row->'raw','{}'::jsonb),auth.uid(),v_import_id) returning id into v_business_id;
    v_primary := true;
    v_phone_text := null;
    v_seen_numbers := '{}'::text[];
    for v_phone in select value from jsonb_array_elements(coalesce(v_row->'phones','[]'::jsonb)) loop
      if not coalesce((v_phone->>'valid')::boolean,false) then continue; end if;
      if (v_phone->>'normalized') = any(v_seen_numbers) then continue; end if;
      v_seen_numbers := array_append(v_seen_numbers,v_phone->>'normalized');
      if v_phone_text is null then v_phone_text := v_phone->>'normalized'; end if;
      insert into public.business_phone_numbers(business_id,phone_raw,phone_normalized,is_primary,source,raw_data)
        values (v_business_id,coalesce(v_phone->>'raw',v_phone->>'normalized'),
          v_phone->>'normalized',v_primary,'CSV/Excel import',coalesce(v_row->'raw','{}'::jsonb));
      v_primary := false;
    end loop;
    insert into public.leads(business_id,owner_id,name,company,phone,source,notes,country,state,
      district,city,area,category,raw_data)
      values (v_business_id,auth.uid(),v_company,v_company,v_phone_text,'CSV/Excel import',
        coalesce(v_row->>'notes',''),coalesce(nullif(v_row->>'country',''),'India'),
        coalesce(v_row->>'state',''),coalesce(v_row->>'district',''),coalesce(v_row->>'city',''),
        coalesce(v_row->>'area',''),coalesce(v_row->>'category',''),coalesce(v_row->'raw','{}'::jsonb))
      returning id into v_lead_id;
    insert into public.lead_import_rows(import_id,row_number,raw_data,normalized_data,status,issue_messages,business_id)
      values (v_import_id,v_row_number,coalesce(v_row->'raw','{}'::jsonb),v_row,'imported',
        coalesce(v_row->'issues','[]'::jsonb),v_business_id);
    v_imported := v_imported + 1;
  end loop;
  update public.lead_imports set status = 'completed', imported_rows = v_imported,
    duplicate_rows = v_duplicates, completed_at = now() where id = v_import_id;
  return jsonb_build_object('importId',v_import_id,'imported',v_imported,'duplicates',v_duplicates);
end $$;
revoke all on function public.crm_import_business_dataset(jsonb,jsonb,jsonb,text) from public;
grant execute on function public.crm_import_business_dataset(jsonb,jsonb,jsonb,text) to authenticated;

create or replace function public.crm_compensate_import(p_import_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business public.business_profiles%rowtype;
  v_archived integer := 0;
  v_review integer := 0;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  perform 1 from public.lead_imports where id = p_import_id and status = 'completed' for update;
  if not found then raise exception 'Completed import not found'; end if;
  for v_business in select * from public.business_profiles
      where created_by_import_id = p_import_id and deleted_at is null for update loop
    if v_business.verification_status <> 'unverified'
      or exists (select 1 from public.call_history h join public.leads l on l.id = h.lead_id
        where l.business_id = v_business.id)
      or exists (select 1 from public.lead_activity_events a join public.leads l on l.id = a.lead_id
        where l.business_id = v_business.id) then
      v_review := v_review + 1;
      continue;
    end if;
    perform public.crm_archive_business_profile(v_business.id);
    v_archived := v_archived + 1;
  end loop;
  update public.lead_imports set compensation_status = case when v_review = 0 then 'completed' else 'review_required' end,
    status = case when v_review = 0 then 'rolled_back' else status end
    where id = p_import_id;
  return jsonb_build_object('archived',v_archived,'reviewRequired',v_review);
end $$;
revoke all on function public.crm_compensate_import(uuid) from public;
grant execute on function public.crm_compensate_import(uuid) to authenticated;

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
          where n.business_id = b.id and n.phone_normalized ilike '%' || p_query || '%'))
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
