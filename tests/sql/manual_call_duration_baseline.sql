-- Synthetic local migration fixture: an agent at the former default limit.
insert into public.ai_agents(id,name,max_call_duration_seconds)
  values('55000000-0000-4000-8000-000000000002','Synthetic prior-default voice agent',900);
