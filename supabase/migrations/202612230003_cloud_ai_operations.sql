-- Vaiket AI CRM cloud operations schema.
-- Apply after 202612230001_crm_core.sql and 202612230002_recordings.sql.
-- Additive only: no reset, destructive rollback, or RLS disablement.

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
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references public.leads(id) on delete set null,
  channel text not null check (channel in ('call','internal')),
  status text not null default 'open' check (status in ('open','closed','archived')),
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_lead_idx on public.conversations(lead_id, last_message_at desc);

create table public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender text not null check (sender in ('customer','agent','ai','system')),
  content text not null,
  provider text,
  external_id text,
  created_at timestamptz not null default now()
);
create index conversation_messages_conversation_idx on public.conversation_messages(conversation_id, created_at);

create table public.call_transcripts (
  id uuid primary key default gen_random_uuid(),
  call_history_id uuid not null unique references public.call_history(id) on delete cascade,
  provider text not null default 'groq-whisper-large-v3-turbo',
  language text,
  transcript text not null default '',
  segments jsonb not null default '[]'::jsonb,
  processing_ms integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.call_ai_analysis (
  id uuid primary key default gen_random_uuid(),
  call_history_id uuid not null unique references public.call_history(id) on delete cascade,
  provider text not null default 'openai',
  model text,
  summary text not null default '',
  sentiment text,
  intent text,
  outcome text,
  next_action text,
  confidence numeric(5,4),
  input_tokens integer,
  output_tokens integer,
  processing_ms integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.sim_devices (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  phone_hint text,
  gateway_type text not null default 'android-jio-sim',
  active boolean not null default true,
  audio_injection_verified boolean not null default false,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.call_events (
  id uuid primary key default gen_random_uuid(),
  call_history_id uuid references public.call_history(id) on delete cascade,
  queue_item_id uuid references public.call_queue_items(id) on delete set null,
  sim_device_id uuid references public.sim_devices(id) on delete set null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index call_events_history_idx on public.call_events(call_history_id, created_at);

create table public.integration_usage (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('groq','openai','google-chirp','tigris','asterisk')),
  operation text not null,
  units numeric(14,4) not null default 0,
  unit_type text not null default 'request',
  cost_usd numeric(14,6) not null default 0,
  latency_ms integer,
  status text not null default 'success' check (status in ('success','error','blocked')),
  error_code text,
  created_at timestamptz not null default now()
);
create index integration_usage_provider_created_idx on public.integration_usage(provider, created_at desc);

create table public.spending_limits (
  id uuid primary key default gen_random_uuid(),
  provider text not null unique check (provider in ('groq','openai','google-chirp','tigris','asterisk')),
  monthly_limit_usd numeric(14,6) not null check (monthly_limit_usd >= 0),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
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
