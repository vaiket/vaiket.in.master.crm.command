-- Atomic configuration edits keep knowledge content and its audit trail in sync.
revoke insert, update, delete on public.knowledge_bases, public.knowledge_base_categories,
  public.knowledge_base_tags, public.ai_agent_knowledge_scopes from authenticated;

create or replace function public.crm_save_knowledge_base(p_id uuid, p_values jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_base public.knowledge_bases%rowtype; v_name text; v_action text;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_values) <> 'object' then raise exception 'Invalid knowledge base'; end if;
  if p_id is not null then
    select * into v_base from public.knowledge_bases where id = p_id for update;
    if not found then raise exception 'Knowledge base not found'; end if;
  end if;
  v_name := trim(coalesce(p_values->>'name',v_base.name,''));
  if v_name = '' or length(v_name) > 200 then raise exception 'Knowledge base name required'; end if;
  if p_id is null then
    insert into public.knowledge_bases(name,description,status,policy_expires_at,created_by,updated_by)
      values (v_name,coalesce(p_values->>'description',''),coalesce(p_values->>'status','draft'),
        nullif(p_values->>'policy_expires_at','')::timestamptz,auth.uid(),auth.uid()) returning * into v_base;
    v_action := 'created';
  else
    update public.knowledge_bases set name = v_name,
      description = coalesce(p_values->>'description',v_base.description),
      status = coalesce(p_values->>'status',v_base.status),
      policy_expires_at = case when p_values ? 'policy_expires_at'
        then nullif(p_values->>'policy_expires_at','')::timestamptz else v_base.policy_expires_at end,
      updated_by = auth.uid(), updated_at = now() where id = p_id returning * into v_base;
    v_action := 'updated';
  end if;
  insert into public.knowledge_base_audit_logs(knowledge_base_id,entity_type,entity_id,action,actor_id)
    values (v_base.id,'knowledge_base',v_base.id,v_action,auth.uid());
  return to_jsonb(v_base);
end $$;

create or replace function public.crm_save_knowledge_category(p_base_id uuid, p_id uuid, p_values jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_category public.knowledge_base_categories%rowtype; v_name text; v_slug text; v_action text;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.knowledge_bases where id = p_base_id) then raise exception 'Knowledge base not found'; end if;
  if p_id is not null then
    select * into v_category from public.knowledge_base_categories
      where id = p_id and knowledge_base_id = p_base_id for update;
    if not found then raise exception 'Category not found'; end if;
  end if;
  v_name := trim(coalesce(p_values->>'name',v_category.name,''));
  if v_name = '' or length(v_name) > 200 then raise exception 'Category name required'; end if;
  v_slug := trim(both '-' from regexp_replace(lower(v_name),'[^a-z0-9]+','-','g'));
  if v_slug = '' then raise exception 'Category slug is empty'; end if;
  if p_id is null then
    insert into public.knowledge_base_categories(knowledge_base_id,name,slug,description,sort_order)
      values (p_base_id,v_name,v_slug,coalesce(p_values->>'description',''),
        coalesce((p_values->>'sort_order')::integer,0)) returning * into v_category;
    v_action := 'created';
  else
    update public.knowledge_base_categories set name = v_name, slug = v_slug,
      description = coalesce(p_values->>'description',v_category.description),
      sort_order = coalesce((p_values->>'sort_order')::integer,v_category.sort_order),updated_at = now()
      where id = p_id returning * into v_category;
    v_action := 'updated';
  end if;
  insert into public.knowledge_base_audit_logs(knowledge_base_id,entity_type,entity_id,action,actor_id)
    values (p_base_id,'category',v_category.id,v_action,auth.uid());
  return to_jsonb(v_category);
end $$;

create or replace function public.crm_save_knowledge_tag(p_base_id uuid, p_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tag public.knowledge_base_tags%rowtype; v_slug text;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.knowledge_bases where id = p_base_id) then raise exception 'Knowledge base not found'; end if;
  if trim(coalesce(p_name,'')) = '' or length(p_name) > 100 then raise exception 'Tag name required'; end if;
  v_slug := trim(both '-' from regexp_replace(lower(trim(p_name)),'[^a-z0-9]+','-','g'));
  if v_slug = '' then raise exception 'Tag slug is empty'; end if;
  insert into public.knowledge_base_tags(knowledge_base_id,name,slug)
    values (p_base_id,trim(p_name),v_slug) returning * into v_tag;
  insert into public.knowledge_base_audit_logs(knowledge_base_id,entity_type,entity_id,action,actor_id)
    values (p_base_id,'tag',v_tag.id,'created',auth.uid());
  return to_jsonb(v_tag);
end $$;

create or replace function public.crm_set_agent_knowledge(p_agent_id uuid, p_scopes jsonb,
  p_instructions text default null, p_required boolean default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_scope jsonb; v_agent public.ai_agents%rowtype; v_count integer := 0;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_scopes) <> 'array' or jsonb_array_length(p_scopes) > 100 then raise exception 'Invalid knowledge scopes'; end if;
  select * into v_agent from public.ai_agents where id = p_agent_id for update;
  if not found then raise exception 'AI agent not found'; end if;
  delete from public.ai_agent_knowledge_scopes where agent_id = p_agent_id;
  for v_scope in select value from jsonb_array_elements(p_scopes) loop
    insert into public.ai_agent_knowledge_scopes(agent_id,knowledge_base_id,category_id,document_id,include_faqs,created_by)
      values (p_agent_id,(v_scope->>'knowledge_base_id')::uuid,
        nullif(v_scope->>'category_id','')::uuid,nullif(v_scope->>'document_id','')::uuid,
        coalesce((v_scope->>'include_faqs')::boolean,true),auth.uid());
    v_count := v_count + 1;
  end loop;
  update public.ai_agents set master_instructions = coalesce(p_instructions,master_instructions),
    master_instructions_required = coalesce(p_required,master_instructions_required),
    updated_by = auth.uid(),updated_at = now() where id = p_agent_id returning * into v_agent;
  return jsonb_build_object('agent',to_jsonb(v_agent),'scopeCount',v_count);
end $$;

revoke all on function public.crm_save_knowledge_base(uuid,jsonb),
  public.crm_save_knowledge_category(uuid,uuid,jsonb),
  public.crm_save_knowledge_tag(uuid,text),
  public.crm_set_agent_knowledge(uuid,jsonb,text,boolean) from public;
grant execute on function public.crm_save_knowledge_base(uuid,jsonb),
  public.crm_save_knowledge_category(uuid,uuid,jsonb),
  public.crm_save_knowledge_tag(uuid,text),
  public.crm_set_agent_knowledge(uuid,jsonb,text,boolean) to authenticated;

create or replace function public.crm_ensure_seller_success(p_base_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_agent public.ai_agents%rowtype; v_existing boolean;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.knowledge_bases where id = p_base_id
    and lower(trim(name)) = lower('Vaiket Seller Success Knowledge Base')) then
    raise exception 'Exact seller success knowledge base not found';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('vaiket:seller-success-agent',0));
  select * into v_agent from public.ai_agents where name = 'Vaiket Seller Success AI' order by created_at limit 1 for update;
  v_existing := found;
  if not v_existing then
    insert into public.ai_agents(name,system_prompt,active,agent_type,llm_provider,model,
      voice_provider,voice_name,voice_speed,language,languages,greeting,conversation_rules,
      conversation_goal,created_by,updated_by)
    values ('Vaiket Seller Success AI',
      'You are Vaiket Seller Success AI. Support sellers in Hindi, Hinglish, and English. Ground business, process, and policy claims only in assigned published knowledge and mandatory instructions. If approved information is unavailable, say so plainly and offer to route the question for confirmation. Never invent policies, amounts, eligibility criteria, or commitments.',
      true,'sales','groq','openai/gpt-oss-20b','sarvam','shubh_hi_conversational',1,
      'Hindi',array['Hindi','Hinglish','English'],
      'Namaste! Main Vaiket Seller Success mein aapki kaise madad kar sakta hoon?',
      '["Never invent policies or business facts","Use assigned published knowledge","Say when approved information is missing","Ask one clear question at a time"]'::jsonb,
      'Help sellers using approved Vaiket knowledge and identify when a question needs human confirmation.',
      auth.uid(),auth.uid()) returning * into v_agent;
  end if;
  delete from public.ai_agent_knowledge_scopes where agent_id = v_agent.id;
  insert into public.ai_agent_knowledge_scopes(agent_id,knowledge_base_id,include_faqs,created_by)
    values (v_agent.id,p_base_id,true,auth.uid());
  return jsonb_build_object('agent',to_jsonb(v_agent),'alreadyExisted',v_existing);
end $$;
revoke all on function public.crm_ensure_seller_success(uuid) from public;
grant execute on function public.crm_ensure_seller_success(uuid) to authenticated;
