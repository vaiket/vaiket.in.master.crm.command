-- AI retrieval and browser test turns use atomic, attributable writes.
create index if not exists leads_owner_created_idx on public.leads(owner_id,created_at desc);
create index if not exists leads_owner_status_idx on public.leads(owner_id,status);
create index if not exists call_history_lead_started_idx on public.call_history(lead_id,started_at desc);
create index if not exists call_history_active_idx on public.call_history(started_at)
  where ended_at is null and outcome in ('initiated','ringing','answered','in-progress','provider_unconfirmed');
create index if not exists business_profiles_active_page_idx on public.business_profiles(created_at desc,id desc)
  where deleted_at is null;
create index if not exists business_phone_page_idx on public.business_phone_numbers(business_id,is_primary desc,created_at);
create index if not exists conversations_owner_updated_idx on public.conversations(created_by,updated_at desc);

revoke insert, update, delete on public.ai_knowledge_retrievals,
  public.ai_knowledge_retrieval_sources from authenticated;

create or replace function public.crm_record_knowledge_retrieval(
  p_agent_id uuid, p_query text, p_language text, p_provider text, p_model text,
  p_context_chars integer, p_sources jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_source jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_sources) <> 'array' or jsonb_array_length(p_sources) > 8
    or length(coalesce(p_query,'')) > 6000 or p_context_chars not between 0 and 12000 then
    raise exception 'Invalid knowledge retrieval record';
  end if;
  if not exists (select 1 from public.ai_agents where id = p_agent_id and active) then
    raise exception 'Active AI agent required';
  end if;
  insert into public.ai_knowledge_retrievals(agent_id,query_text,language,provider,model,
    source_count,context_chars,created_by)
    values (p_agent_id,coalesce(p_query,''),coalesce(p_language,'auto'),p_provider,p_model,
      jsonb_array_length(p_sources),p_context_chars,auth.uid()) returning id into v_id;
  for v_source in select value from jsonb_array_elements(p_sources) loop
    insert into public.ai_knowledge_retrieval_sources(retrieval_id,source_type,source_id,
      title,relevance_score,version,content_chars)
      values (v_id,v_source->>'sourceType',nullif(v_source->>'sourceId','')::uuid,
        left(coalesce(v_source->>'title',''),300),coalesce((v_source->>'relevanceScore')::numeric,0),
        nullif(v_source->>'version','')::integer,coalesce((v_source->>'contentChars')::integer,0));
  end loop;
  return v_id;
end $$;

create or replace function public.crm_append_browser_test_turn(
  p_conversation_id uuid, p_agent_id uuid, p_user_text text, p_ai_text text,
  p_provider text, p_latency_ms integer)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_conversation public.conversations%rowtype; v_id uuid;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_user_text is null or length(trim(p_user_text)) < 1 or length(p_user_text) > 6000
    or p_ai_text is null or length(p_ai_text) > 20000 or p_latency_ms not between 0 and 120000 then
    raise exception 'Invalid browser test turn';
  end if;
  if not exists (select 1 from public.ai_agents where id = p_agent_id and active) then
    raise exception 'Active AI agent required';
  end if;
  if p_conversation_id is null then
    insert into public.conversations(ai_agent_id,channel,session_type,status,last_message_at,created_by)
      values (p_agent_id,'internal','browser_test','open',now(),auth.uid()) returning id into v_id;
  else
    select * into v_conversation from public.conversations where id = p_conversation_id for update;
    if not found or v_conversation.session_type <> 'browser_test' or v_conversation.ai_agent_id <> p_agent_id
      or not (public.is_manager() or v_conversation.created_by = auth.uid()) then
      raise exception 'Browser test session access required' using errcode = '42501';
    end if;
    v_id := p_conversation_id;
  end if;
  insert into public.conversation_messages(conversation_id,sender,content,provider)
    values (v_id,'customer',p_user_text,'browser');
  insert into public.conversation_messages(conversation_id,sender,content,provider,latency_ms)
    values (v_id,'ai',p_ai_text,p_provider,p_latency_ms);
  update public.conversations set last_message_at = now(),updated_at = now() where id = v_id;
  return v_id;
end $$;
revoke all on function public.crm_record_knowledge_retrieval(uuid,text,text,text,text,integer,jsonb),
  public.crm_append_browser_test_turn(uuid,uuid,text,text,text,integer) from public;
grant execute on function public.crm_record_knowledge_retrieval(uuid,text,text,text,text,integer,jsonb),
  public.crm_append_browser_test_turn(uuid,uuid,text,text,text,integer) to authenticated;

create or replace function public.crm_recording_storage_summary()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.is_manager() then jsonb_build_object(
    'usedBytes',coalesce(sum(size_bytes) filter (where status = 'ready'),0),
    'recordingCount',count(*) filter (where status = 'ready'),
    'minutes',round(coalesce(sum(duration_seconds) filter (where status = 'ready'),0) / 60.0))
  else null end from public.recordings;
$$;
revoke all on function public.crm_recording_storage_summary() from public;
grant execute on function public.crm_recording_storage_summary() to authenticated;
