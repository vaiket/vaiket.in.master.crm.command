-- Vaiket AI CRM core schema. Apply with Supabase CLI or SQL editor.
create extension if not exists "pgcrypto";

create type public.app_role as enum ('admin', 'manager', 'agent');
create type public.lead_status as enum ('new', 'contacted', 'interested', 'qualified', 'converted', 'unqualified');
create type public.call_queue_status as enum ('queued', 'running', 'paused', 'completed', 'stopped', 'failed');
create type public.call_item_status as enum ('pending', 'calling', 'retry_scheduled', 'completed', 'failed', 'skipped');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role public.app_role not null default 'agent',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.profiles(id) on delete set null,
  name text not null,
  company text not null default '',
  email text,
  phone text,
  source text not null default 'Manual',
  status public.lead_status not null default 'new',
  consented_to_call boolean not null default false,
  consented_at timestamptz,
  do_not_contact boolean not null default false,
  consent_source text,
  notes text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index leads_phone_idx on public.leads(phone);
create index leads_email_idx on public.leads(email);
create index leads_status_idx on public.leads(status);
create unique index leads_phone_unique_idx on public.leads(phone) where phone is not null and phone <> '';

create table public.ai_agents (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  system_prompt text not null default '',
  voice text,
  language text not null default 'English',
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.call_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  ai_agent_id uuid references public.ai_agents(id) on delete set null,
  priority integer not null default 5 check (priority between 1 and 10),
  scheduled_start timestamptz,
  max_retries integer not null default 2 check (max_retries between 0 and 5),
  retry_delay_minutes integer not null default 30,
  status public.call_queue_status not null default 'paused',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.call_queue_items (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.call_campaigns(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  status public.call_item_status not null default 'pending',
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  locked_at timestamptz,
  locked_by text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique(campaign_id, lead_id)
);
create index call_queue_ready_idx on public.call_queue_items(status, next_attempt_at);

create table public.call_history (
  id uuid primary key default gen_random_uuid(),
  queue_item_id uuid references public.call_queue_items(id) on delete set null,
  lead_id uuid not null references public.leads(id) on delete cascade,
  campaign_id uuid references public.call_campaigns(id) on delete set null,
  phone text not null,
  outcome text not null default 'unknown',
  duration_seconds integer not null default 0,
  recording_path text,
  transcript text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  assigned_to uuid references public.profiles(id) on delete set null,
  title text not null,
  due_at timestamptz not null,
  completed_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create or replace function public.is_staff() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;
create or replace function public.is_manager() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','manager'));
$$;

alter table public.profiles enable row level security;
alter table public.leads enable row level security;
alter table public.ai_agents enable row level security;
alter table public.call_campaigns enable row level security;
alter table public.call_queue_items enable row level security;
alter table public.call_history enable row level security;
alter table public.follow_ups enable row level security;

create policy "staff can read profiles" on public.profiles for select to authenticated using (public.is_staff());
create policy "staff can update own profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "staff can manage leads" on public.leads for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage agents" on public.ai_agents for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage campaigns" on public.call_campaigns for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage queue" on public.call_queue_items for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage history" on public.call_history for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage follow ups" on public.follow_ups for all to authenticated using (public.is_staff()) with check (public.is_staff());

create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin insert into public.profiles(id, full_name) values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', '')); return new; end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();

alter publication supabase_realtime add table public.leads, public.call_campaigns, public.call_queue_items, public.call_history, public.follow_ups;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.leads, public.ai_agents, public.call_campaigns, public.call_queue_items, public.call_history, public.follow_ups to authenticated;
