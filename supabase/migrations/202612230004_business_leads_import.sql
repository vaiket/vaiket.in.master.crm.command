-- Business lead model and safe import audit trail. Additive only: no existing data is dropped.
create table if not exists public.business_profiles (
  id uuid primary key default gen_random_uuid(),
  company_name text not null default '',
  branch_name text not null default '',
  category text not null default '',
  country text not null default 'India',
  state text not null default '',
  district text not null default '',
  city text not null default '',
  area text not null default '',
  website text,
  social_links jsonb not null default '{}'::jsonb,
  notes text not null default '',
  source text not null default 'Manual',
  raw_data jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_phone_numbers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.business_profiles(id) on delete cascade,
  phone_raw text not null,
  phone_normalized text not null,
  country_code text not null default '+91',
  label text not null default 'main',
  is_primary boolean not null default false,
  do_not_contact boolean not null default false,
  consented_to_call boolean not null default false,
  consented_at timestamptz,
  consent_source text,
  source text not null default 'Import',
  raw_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists business_phone_normalized_unique_idx
  on public.business_phone_numbers(phone_normalized);
create index if not exists business_phone_business_idx on public.business_phone_numbers(business_id);
create index if not exists business_phone_call_eligible_idx
  on public.business_phone_numbers(do_not_contact, consented_to_call, phone_normalized);
create index if not exists business_profiles_location_idx
  on public.business_profiles(country, state, district, city, area);
create index if not exists business_profiles_category_idx on public.business_profiles(category);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'leads_business_id_fkey') then
    alter table public.leads add constraint leads_business_id_fkey
      foreign key (business_id) references public.business_profiles(id) on delete set null;
  end if;
exception when undefined_column then
  alter table public.leads add column business_id uuid;
  alter table public.leads add constraint leads_business_id_fkey
    foreign key (business_id) references public.business_profiles(id) on delete set null;
end $$;

alter table public.leads add column if not exists business_id uuid;
alter table public.leads add column if not exists branch_name text not null default '';
alter table public.leads add column if not exists country text not null default 'India';
alter table public.leads add column if not exists state text not null default '';
alter table public.leads add column if not exists district text not null default '';
alter table public.leads add column if not exists city text not null default '';
alter table public.leads add column if not exists area text not null default '';
alter table public.leads add column if not exists category text not null default '';
alter table public.leads add column if not exists raw_data jsonb not null default '{}'::jsonb;
create index if not exists leads_business_idx on public.leads(business_id);

alter table public.call_history add column if not exists business_phone_id uuid references public.business_phone_numbers(id) on delete set null;
create index if not exists call_history_business_phone_idx on public.call_history(business_phone_id, created_at desc);
alter table public.call_queue_items add column if not exists business_phone_id uuid references public.business_phone_numbers(id) on delete set null;
create index if not exists call_queue_business_phone_idx on public.call_queue_items(business_phone_id);

create table if not exists public.lead_imports (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  source text not null default 'CSV import',
  file_hash text,
  header_row integer,
  column_mapping jsonb not null default '{}'::jsonb,
  status text not null default 'preview' check (status in ('preview','importing','completed','failed','rolled_back')),
  total_rows integer not null default 0,
  parsed_rows integer not null default 0,
  valid_rows integer not null default 0,
  duplicate_rows integer not null default 0,
  missing_phone_rows integer not null default 0,
  malformed_rows integer not null default 0,
  imported_rows integer not null default 0,
  error_message text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.lead_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.lead_imports(id) on delete cascade,
  row_number integer not null,
  raw_data jsonb not null default '{}'::jsonb,
  normalized_data jsonb not null default '{}'::jsonb,
  status text not null default 'review' check (status in ('review','valid','duplicate','missing_phone','malformed','imported','skipped')),
  issue_messages jsonb not null default '[]'::jsonb,
  duplicate_of uuid references public.business_profiles(id) on delete set null,
  business_id uuid references public.business_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(import_id, row_number)
);
create index if not exists lead_import_rows_status_idx on public.lead_import_rows(import_id, status);

create table if not exists public.saved_lead_views (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  filters jsonb not null default '{}'::jsonb,
  columns jsonb not null default '[]'::jsonb,
  created_by uuid references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.business_profiles enable row level security;
alter table public.business_phone_numbers enable row level security;
alter table public.lead_imports enable row level security;
alter table public.lead_import_rows enable row level security;
alter table public.saved_lead_views enable row level security;

drop policy if exists "staff can manage business profiles" on public.business_profiles;
create policy "staff can manage business profiles" on public.business_profiles for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage business phones" on public.business_phone_numbers;
create policy "staff can manage business phones" on public.business_phone_numbers for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage lead imports" on public.lead_imports;
create policy "staff can manage lead imports" on public.lead_imports for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage lead import rows" on public.lead_import_rows;
create policy "staff can manage lead import rows" on public.lead_import_rows for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage saved lead views" on public.saved_lead_views;
create policy "staff can manage saved lead views" on public.saved_lead_views for all to authenticated using (public.is_staff()) with check (public.is_staff());

grant select, insert, update, delete on public.business_profiles, public.business_phone_numbers,
  public.lead_imports, public.lead_import_rows, public.saved_lead_views to authenticated;
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'business_profiles') then alter publication supabase_realtime add table public.business_profiles; end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'business_phone_numbers') then alter publication supabase_realtime add table public.business_phone_numbers; end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lead_imports') then alter publication supabase_realtime add table public.lead_imports; end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lead_import_rows') then alter publication supabase_realtime add table public.lead_import_rows; end if;
end $$;
