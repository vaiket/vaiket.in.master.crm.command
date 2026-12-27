-- Lead lifecycle, verification, smart lists and campaign targeting. Additive and rerunnable.
alter table public.business_profiles add column if not exists verification_status text not null default 'unverified';
alter table public.business_profiles add column if not exists verification_notes text not null default '';
alter table public.business_profiles add column if not exists verified_at timestamptz;
alter table public.business_profiles add column if not exists verified_by uuid references public.profiles(id) on delete set null;
alter table public.business_phone_numbers add column if not exists reachability_status text not null default 'unknown';
alter table public.business_phone_numbers add column if not exists last_reached_at timestamptz;
alter table public.business_phone_numbers add column if not exists last_attempt_at timestamptz;
alter table public.business_phone_numbers add column if not exists retry_count integer not null default 0;
alter table public.business_phone_numbers add column if not exists cooldown_until timestamptz;
alter table public.leads add column if not exists engagement_status text not null default 'inactive';
alter table public.leads add column if not exists last_activity_at timestamptz;
alter table public.leads add column if not exists inactivity_since timestamptz;

alter table public.ai_agents add column if not exists purpose text not null default 'sales';
alter table public.ai_agents add column if not exists languages text[] not null default array['English'];
alter table public.ai_agents add column if not exists knowledge_base jsonb not null default '[]'::jsonb;
alter table public.ai_agents add column if not exists conversation_goal text not null default '';
alter table public.ai_agents add column if not exists max_duration_seconds integer not null default 600;
alter table public.ai_agents add column if not exists voice_provider text not null default 'google-chirp-3-hd';

alter table public.call_campaigns add column if not exists target_state text not null default '';
alter table public.call_campaigns add column if not exists target_district text not null default '';
alter table public.call_campaigns add column if not exists target_city text not null default '';
alter table public.call_campaigns add column if not exists target_category text not null default '';
alter table public.call_campaigns add column if not exists target_lead_status text not null default '';
alter table public.call_campaigns add column if not exists daily_limit integer not null default 100;
alter table public.call_campaigns add column if not exists cooldown_hours integer not null default 24;
alter table public.call_campaigns add column if not exists eligibility_rules jsonb not null default '{}'::jsonb;
alter table public.call_ai_analysis add column if not exists confidence_evidence jsonb not null default '{}'::jsonb;
alter table public.call_ai_analysis add column if not exists manually_corrected boolean not null default false;
alter table public.call_ai_analysis add column if not exists corrected_by uuid references public.profiles(id) on delete set null;
alter table public.call_ai_analysis add column if not exists corrected_at timestamptz;

create table if not exists public.business_verification_reviews (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.business_profiles(id) on delete cascade,
  previous_status text not null,
  new_status text not null,
  evidence jsonb not null default '{}'::jsonb,
  notes text not null default '',
  corrected_fields jsonb not null default '{}'::jsonb,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz not null default now()
);
create index if not exists business_verification_status_idx on public.business_profiles(verification_status);
create index if not exists phone_reachability_status_idx on public.business_phone_numbers(reachability_status, cooldown_until);

create table if not exists public.lead_activity_events (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  activity_type text not null,
  source text not null default 'crm',
  summary text not null default '',
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null
);
create index if not exists lead_activity_lead_time_idx on public.lead_activity_events(lead_id, occurred_at desc);

create table if not exists public.smart_lists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  list_type text not null default 'custom',
  filters jsonb not null default '{}'::jsonb,
  inactivity_days integer not null default 30,
  retry_limit integer not null default 3,
  cooldown_hours integer not null default 24,
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.campaign_analytics (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.call_campaigns(id) on delete cascade,
  metric_date date not null default current_date,
  eligible_count integer not null default 0,
  queued_count integer not null default 0,
  completed_count integer not null default 0,
  connected_count integer not null default 0,
  interested_count integer not null default 0,
  conversion_count integer not null default 0,
  retry_count integer not null default 0,
  avg_confidence numeric(5,4),
  unique(campaign_id, metric_date)
);

alter table public.business_verification_reviews enable row level security;
alter table public.lead_activity_events enable row level security;
alter table public.smart_lists enable row level security;
alter table public.campaign_analytics enable row level security;
drop policy if exists "staff can manage verification reviews" on public.business_verification_reviews;
create policy "staff can manage verification reviews" on public.business_verification_reviews for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage lead activity" on public.lead_activity_events;
create policy "staff can manage lead activity" on public.lead_activity_events for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage smart lists" on public.smart_lists;
create policy "staff can manage smart lists" on public.smart_lists for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage campaign analytics" on public.campaign_analytics;
create policy "staff can manage campaign analytics" on public.campaign_analytics for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.business_verification_reviews, public.lead_activity_events, public.smart_lists, public.campaign_analytics to authenticated;
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='business_profiles') then alter publication supabase_realtime add table public.business_profiles; end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='business_phone_numbers') then alter publication supabase_realtime add table public.business_phone_numbers; end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='smart_lists') then alter publication supabase_realtime add table public.smart_lists; end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='campaign_analytics') then alter publication supabase_realtime add table public.campaign_analytics; end if;
end $$;
