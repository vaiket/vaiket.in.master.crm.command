\set ON_ERROR_STOP on
-- Execute after milestone01_security_calls.sql in the disposable local database.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select set_config('request.jwt.claim.role','authenticated',false);

do $$
declare v_result jsonb; v_id uuid; v_business uuid; v_count integer;
begin
  v_result := public.crm_import_business_dataset(
    '[{"rowNumber":2,"company":"Import sample A","city":"Test City","status":"valid","raw":{"company":"Import sample A"},"phones":[{"raw":"8888888881","normalized":"+918888888881","valid":true}],"issues":[]},{"rowNumber":3,"company":"Import sample A","city":"Test City","status":"valid","raw":{"company":"Import sample A"},"phones":[{"raw":"8888888881","normalized":"+918888888881","valid":true}],"issues":[]}]'::jsonb,
    '{"totalPhysicalRows":2,"parsed":2,"valid":2,"duplicates":0,"missingPhone":0,"malformed":0,"headerRow":1}'::jsonb,
    '{}'::jsonb,'local-test.csv');
  v_id := (v_result->>'importId')::uuid;
  if (v_result->>'imported')::integer <> 1 or (v_result->>'duplicates')::integer <> 1 then
    raise exception 'Import duplicate handling failed: %', v_result;
  end if;
  select count(*) into v_count from public.lead_import_rows where import_id = v_id;
  if v_count <> 2 then raise exception 'Import audit rows missing'; end if;
  select id into v_business from public.business_profiles where created_by_import_id = v_id;
  if not exists (select 1 from public.leads where business_id = v_business and not consented_to_call) then
    raise exception 'Imported lead missing or auto-consented';
  end if;
  v_result := public.crm_list_businesses('Import sample A','','','all',1,25);
  if (v_result->>'total')::integer <> 1 then raise exception 'Pagination search failed: %',v_result; end if;
  v_result := public.crm_compensate_import(v_id);
  if (v_result->>'archived')::integer <> 1 then raise exception 'Import compensation failed: %',v_result; end if;
  if not exists (select 1 from public.business_profiles where id = v_business and deleted_at is not null)
    or not exists (select 1 from public.leads where business_id = v_business)
    or not exists (select 1 from public.lead_import_rows where import_id = v_id) then
    raise exception 'Compensation destroyed history';
  end if;
end $$;
do $$
declare v_retrieval uuid; v_conversation uuid; v_count integer;
begin
  v_retrieval := public.crm_record_knowledge_retrieval(
    '20000000-0000-4000-8000-000000000001','Local question','English','groq','mock',100,
    '[{"sourceType":"master_instructions","sourceId":"20000000-0000-4000-8000-000000000001","title":"Test","relevanceScore":1,"contentChars":4}]'::jsonb);
  select count(*) into v_count from public.ai_knowledge_retrieval_sources where retrieval_id = v_retrieval;
  if v_count <> 1 then raise exception 'Retrieval sources were not committed'; end if;
  v_conversation := public.crm_append_browser_test_turn(null,'20000000-0000-4000-8000-000000000001',
    'Hello','Hi','groq',100);
  perform public.crm_append_browser_test_turn(v_conversation,'20000000-0000-4000-8000-000000000001',
    'Second','Reply','groq',120);
  select count(*) into v_count from public.conversation_messages where conversation_id = v_conversation;
  if v_count <> 4 then raise exception 'Browser test turn history missing'; end if;
end $$;

do $$
declare v_base jsonb; v_category jsonb; v_tag jsonb; v_agent jsonb; v_count integer;
begin
  v_base := public.crm_save_knowledge_base(null,'{"name":"Transactional local base"}'::jsonb);
  v_category := public.crm_save_knowledge_category((v_base->>'id')::uuid,null,'{"name":"Policy"}'::jsonb);
  v_tag := public.crm_save_knowledge_tag((v_base->>'id')::uuid,'Approved');
  v_agent := public.crm_set_agent_knowledge('20000000-0000-4000-8000-000000000001',
    jsonb_build_array(jsonb_build_object('knowledge_base_id',v_base->>'id')),null,null);
  if v_category->>'slug' <> 'policy' or v_tag->>'slug' <> 'approved'
    or (v_agent->>'scopeCount')::integer <> 1 then raise exception 'Knowledge configuration failed'; end if;
  select count(*) into v_count from public.knowledge_base_audit_logs where knowledge_base_id = (v_base->>'id')::uuid;
  if v_count <> 3 then raise exception 'Knowledge configuration audit missing'; end if;
  begin
    perform public.crm_save_knowledge_category((v_base->>'id')::uuid,null,'{"name":"Policy"}'::jsonb);
    raise exception 'Duplicate category was accepted';
  exception when unique_violation then null;
  end;
  select count(*) into v_count from public.knowledge_base_audit_logs where knowledge_base_id = (v_base->>'id')::uuid;
  if v_count <> 3 then raise exception 'Failed write left an audit record'; end if;
  v_base := public.crm_save_knowledge_base(null,'{"name":"Vaiket Seller Success Knowledge Base"}'::jsonb);
  v_agent := public.crm_ensure_seller_success((v_base->>'id')::uuid);
  if (v_agent->>'alreadyExisted')::boolean then raise exception 'Seller agent unexpectedly existed'; end if;
  v_agent := public.crm_ensure_seller_success((v_base->>'id')::uuid);
  if not (v_agent->>'alreadyExisted')::boolean then raise exception 'Seller agent was duplicated'; end if;
end $$;

do $$
declare v_base uuid; v_doc jsonb; v_id uuid; v_count integer;
begin
  v_base := (public.crm_save_knowledge_base(null,'{"name":"Local knowledge test"}'::jsonb)->>'id')::uuid;
  v_doc := public.crm_save_knowledge_document(v_base,null,'{"title":"Local policy","content":"First"}'::jsonb,null);
  v_id := (v_doc->>'id')::uuid;
  v_doc := public.crm_save_knowledge_document(v_base,v_id,'{"content":"Second"}'::jsonb,null);
  if (v_doc->>'version')::integer <> 2 then raise exception 'Knowledge version did not increment'; end if;
  v_doc := public.crm_save_knowledge_document(v_base,v_id,'{}'::jsonb,1);
  if v_doc->>'content' <> 'First' or (v_doc->>'version')::integer <> 3 then
    raise exception 'Knowledge rollback failed: %',v_doc;
  end if;
  select count(*) into v_count from public.knowledge_base_versions where document_id = v_id;
  if v_count <> 3 then raise exception 'Knowledge history missing'; end if;
  select count(*) into v_count from public.knowledge_base_audit_logs where entity_id = v_id;
  if v_count <> 3 then raise exception 'Knowledge audit trail missing'; end if;
end $$;
reset role;
select 'milestone01 import and knowledge database checks passed' as result;
