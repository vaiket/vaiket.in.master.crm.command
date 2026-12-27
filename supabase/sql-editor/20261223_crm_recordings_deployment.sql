-- Vaiket AI CRM: additive deployment for the remote Supabase project.
-- Execute this file once in the Supabase SQL Editor.
-- Order: CRM core schema, then recordings schema.
-- This script does not reset data or disable RLS.

-- =========================
-- 1. CRM core schema
-- =========================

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

-- =========================
-- 2. Recordings schema
-- =========================

create type public.recording_status as enum ('processing','uploading','ready','failed');
create table public.recordings (
  id uuid primary key default gen_random_uuid(),
  call_history_id uuid references public.call_history(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  direction text not null check (direction in ('incoming','outgoing')),
  status public.recording_status not null default 'processing',
  object_key text unique,
  original_filename text,
  content_type text not null default 'audio/mpeg',
  format text not null default 'mp3',
  bitrate_kbps integer not null default 32,
  sample_rate_hz integer not null default 16000,
  channels integer not null default 1,
  size_bytes bigint not null default 0,
  duration_seconds integer not null default 0,
  checksum_sha256 text,
  upload_attempts integer not null default 0,
  last_error text,
  retention_approved_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index recordings_status_idx on public.recordings(status);
create index recordings_created_at_idx on public.recordings(created_at desc);
create unique index recordings_checksum_unique_idx on public.recordings(checksum_sha256) where checksum_sha256 is not null;
alter table public.recordings enable row level security;
create policy "staff can read recordings" on public.recordings for select to authenticated using (public.is_staff());
create policy "staff can create recordings" on public.recordings for insert to authenticated with check (public.is_staff());
create policy "staff can update recordings" on public.recordings for update to authenticated using (public.is_staff()) with check (public.is_staff());
alter publication supabase_realtime add table public.recordings;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.leads, public.ai_agents, public.call_campaigns, public.call_queue_items, public.call_history, public.follow_ups, public.recordings to authenticated;

-- =========================
-- 3. Cloud AI operations
-- =========================

create table public.customer_memory (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null unique references public.leads(id) on delete cascade,
  summary text not null default '',
  preferences jsonb not null default '{}'::jsonb,
  facts jsonb not null default '[]'::jsonb,
  last_synced_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table public.conversations (
  id uuid primary key default gen_random_uuid(), lead_id uuid references public.leads(id) on delete set null,
  channel text not null check (channel in ('call','internal')), status text not null default 'open' check (status in ('open','closed','archived')),
  last_message_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index conversations_lead_idx on public.conversations(lead_id, last_message_at desc);
create table public.conversation_messages (
  id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender text not null check (sender in ('customer','agent','ai','system')), content text not null, provider text, external_id text,
  created_at timestamptz not null default now()
);
create index conversation_messages_conversation_idx on public.conversation_messages(conversation_id, created_at);
create table public.call_transcripts (
  id uuid primary key default gen_random_uuid(), call_history_id uuid not null unique references public.call_history(id) on delete cascade,
  provider text not null default 'groq-whisper-large-v3-turbo', language text, transcript text not null default '', segments jsonb not null default '[]'::jsonb,
  processing_ms integer, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.call_ai_analysis (
  id uuid primary key default gen_random_uuid(), call_history_id uuid not null unique references public.call_history(id) on delete cascade,
  provider text not null default 'openai', model text, summary text not null default '', sentiment text, intent text, outcome text, next_action text,
  confidence numeric(5,4), input_tokens integer, output_tokens integer, processing_ms integer,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.sim_devices (
  id uuid primary key default gen_random_uuid(), label text not null, phone_hint text, gateway_type text not null default 'android-jio-sim',
  active boolean not null default true, audio_injection_verified boolean not null default false, last_seen_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.call_events (
  id uuid primary key default gen_random_uuid(), call_history_id uuid references public.call_history(id) on delete cascade,
  queue_item_id uuid references public.call_queue_items(id) on delete set null, sim_device_id uuid references public.sim_devices(id) on delete set null,
  event_type text not null, payload jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index call_events_history_idx on public.call_events(call_history_id, created_at);
create table public.integration_usage (
  id uuid primary key default gen_random_uuid(), provider text not null check (provider in ('groq','openai','google-chirp','tigris','asterisk')),
  operation text not null, units numeric(14,4) not null default 0, unit_type text not null default 'request', cost_usd numeric(14,6) not null default 0,
  latency_ms integer, status text not null default 'success' check (status in ('success','error','blocked')), error_code text,
  created_at timestamptz not null default now()
);
create index integration_usage_provider_created_idx on public.integration_usage(provider, created_at desc);
create table public.spending_limits (
  id uuid primary key default gen_random_uuid(), provider text not null unique check (provider in ('groq','openai','google-chirp','tigris','asterisk')),
  monthly_limit_usd numeric(14,6) not null check (monthly_limit_usd >= 0), enabled boolean not null default true, updated_at timestamptz not null default now()
);

alter table public.customer_memory enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_messages enable row level security;
alter table public.call_transcripts enable row level security;
alter table public.call_ai_analysis enable row level security;
alter table public.sim_devices enable row level security;
alter table public.call_events enable row level security;
alter table public.integration_usage enable row level security;
alter table public.spending_limits enable row level security;
create policy "staff can manage customer memory" on public.customer_memory for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage conversations" on public.conversations for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage conversation messages" on public.conversation_messages for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage transcripts" on public.call_transcripts for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage call analysis" on public.call_ai_analysis for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage sim devices" on public.sim_devices for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can manage call events" on public.call_events for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can read integration usage" on public.integration_usage for select to authenticated using (public.is_staff());
create policy "managers can manage spending limits" on public.spending_limits for all to authenticated using (public.is_manager()) with check (public.is_manager());
alter publication supabase_realtime add table public.customer_memory, public.conversations, public.conversation_messages, public.call_transcripts, public.call_ai_analysis, public.sim_devices, public.call_events, public.integration_usage, public.spending_limits;
grant select, insert, update, delete on public.customer_memory, public.conversations, public.conversation_messages, public.call_transcripts, public.call_ai_analysis, public.sim_devices, public.call_events, public.integration_usage, public.spending_limits to authenticated;
