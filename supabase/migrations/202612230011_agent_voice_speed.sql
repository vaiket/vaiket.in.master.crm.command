-- Persist Sarvam Bulbul playback pace; additive and bounded to the provider's supported range.
alter table public.ai_agents
  add column if not exists voice_speed numeric(2,1) not null default 1.0
  check (voice_speed between 0.5 and 2.0);
