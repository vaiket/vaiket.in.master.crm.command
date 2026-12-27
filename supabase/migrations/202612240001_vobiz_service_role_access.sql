-- Allow the backend-only Supabase secret key to serve Vobiz callbacks.
-- These grants are limited to the tables used by the live call path; RLS
-- policies for anon/authenticated users are unchanged.
grant select on table public.ai_agents to service_role;
grant select on table public.leads to service_role;
grant select on table public.ai_agent_knowledge_scopes to service_role;
grant select on table public.knowledge_base_documents to service_role;
grant select on table public.knowledge_base_faqs to service_role;
grant select on table public.knowledge_bases to service_role;

grant select, insert, update on table public.conversations to service_role;
grant select, insert on table public.conversation_messages to service_role;
grant select, insert on table public.call_events to service_role;
grant select, insert, update on table public.call_history to service_role;
grant select, insert on table public.recordings to service_role;
grant insert on table public.integration_usage to service_role;

grant execute on function public.retrieve_agent_knowledge(uuid, text, integer) to service_role;
