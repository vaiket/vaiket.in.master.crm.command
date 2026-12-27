-- Configurable conversational provider for AI Agent Studio. Additive and safe to rerun.
alter table public.ai_agents
  add column if not exists llm_provider text not null default 'groq';

alter table public.ai_agents
  alter column model set default 'openai/gpt-oss-20b';

alter table public.ai_agents
  drop constraint if exists ai_agents_llm_provider_check;
alter table public.ai_agents
  add constraint ai_agents_llm_provider_check check (llm_provider in ('groq', 'openai'));
