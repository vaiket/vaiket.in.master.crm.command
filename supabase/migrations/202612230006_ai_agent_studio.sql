-- Persistent AI Agent Studio configuration and browser test telemetry.
-- Additive only; apply after 202612230003_cloud_ai_operations.sql.

alter table public.ai_agents
  add column if not exists agent_type text not null default 'sales',
  add column if not exists voice_provider text not null default 'google-chirp',
  add column if not exists voice_name text,
  add column if not exists languages text[] not null default array['English'],
  add column if not exists greeting text not null default '',
  add column if not exists knowledge_base jsonb not null default '[]'::jsonb,
  add column if not exists conversation_rules jsonb not null default '[]'::jsonb,
  add column if not exists conversation_goal text not null default '',
  add column if not exists max_call_duration_seconds integer not null default 900 check (max_call_duration_seconds between 30 and 7200),
  add column if not exists allow_interruptions boolean not null default true,
  add column if not exists capture_transcript boolean not null default true,
  add column if not exists model text not null default 'gpt-4o-mini',
  add column if not exists temperature numeric(3,2) not null default 0.30 check (temperature between 0 and 2),
  add column if not exists updated_by uuid references public.profiles(id) on delete set null;

alter table public.conversations
  add column if not exists ai_agent_id uuid references public.ai_agents(id) on delete set null,
  add column if not exists session_type text not null default 'internal';
create index if not exists conversations_agent_session_idx on public.conversations(ai_agent_id, session_type, updated_at desc);

alter table public.conversation_messages
  add column if not exists latency_ms integer,
  add column if not exists interrupted boolean not null default false,
  add column if not exists audio_duration_ms integer;

alter table public.ai_agents enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_messages enable row level security;

drop policy if exists "staff can manage ai agents" on public.ai_agents;
create policy "staff can manage ai agents" on public.ai_agents for all to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff can manage conversations" on public.conversations;
create policy "staff can manage conversations" on public.conversations for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff can manage conversation messages" on public.conversation_messages;
create policy "staff can manage conversation messages" on public.conversation_messages for all to authenticated using (public.is_staff()) with check (public.is_staff());

do $$ begin
  alter publication supabase_realtime add table public.ai_agents;
exception when duplicate_object then null;
end $$;

grant select, insert, update, delete on public.ai_agents, public.conversations, public.conversation_messages to authenticated;
