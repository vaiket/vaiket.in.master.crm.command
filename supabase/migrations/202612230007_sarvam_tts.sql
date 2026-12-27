-- Sarvam AI is the selected cloud TTS provider. Additive and safe to rerun.

alter table public.ai_agents alter column voice_provider set default 'sarvam';
update public.ai_agents set voice_provider = 'sarvam' where voice_provider in ('google-chirp', 'google-chirp-3-hd');

alter table public.integration_usage drop constraint if exists integration_usage_provider_check;
alter table public.integration_usage add constraint integration_usage_provider_check check (provider in ('groq','openai','google-chirp','sarvam','tigris','asterisk'));
alter table public.spending_limits drop constraint if exists spending_limits_provider_check;
alter table public.spending_limits add constraint spending_limits_provider_check check (provider in ('groq','openai','google-chirp','sarvam','tigris','asterisk'));
