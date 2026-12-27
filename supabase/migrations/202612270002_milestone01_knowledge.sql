-- Knowledge content, its version and its audit record now commit together.
alter table public.knowledge_base_faqs add column if not exists published_at timestamptz;

-- Version and audit records are append-only through the trusted save procedures.
revoke insert, update, delete on public.knowledge_base_documents,
  public.knowledge_base_faqs, public.knowledge_base_versions,
  public.knowledge_base_audit_logs from authenticated;
drop policy if exists "staff manage knowledge base documents" on public.knowledge_base_documents;
create policy "staff read knowledge documents" on public.knowledge_base_documents
  for select to authenticated using (public.is_staff());
drop policy if exists "staff manage knowledge base faqs" on public.knowledge_base_faqs;
create policy "staff read knowledge faqs" on public.knowledge_base_faqs
  for select to authenticated using (public.is_staff());
drop policy if exists "staff manage knowledge base audit logs" on public.knowledge_base_audit_logs;
create policy "staff read knowledge audit logs" on public.knowledge_base_audit_logs
  for select to authenticated using (public.is_staff());

create or replace function public.crm_save_knowledge_document(
  p_base_id uuid, p_document_id uuid, p_values jsonb, p_rollback_version integer default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.knowledge_base_documents%rowtype;
  v_values jsonb := coalesce(p_values,'{}'::jsonb);
  v_snapshot jsonb;
  v_title text;
  v_slug text;
  v_note text;
  v_action text;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.knowledge_bases where id = p_base_id) then
    raise exception 'Knowledge base not found';
  end if;
  if p_document_id is not null then
    select * into v_doc from public.knowledge_base_documents
      where id = p_document_id and knowledge_base_id = p_base_id for update;
    if not found then raise exception 'Document not found'; end if;
    if p_rollback_version is not null then
      select snapshot into v_snapshot from public.knowledge_base_versions
        where knowledge_base_id = p_base_id and document_id = p_document_id
          and version = p_rollback_version order by created_at desc limit 1;
      if v_snapshot is null then raise exception 'Version not found'; end if;
      v_values := v_snapshot || v_values;
    end if;
  elsif p_rollback_version is not null then raise exception 'Cannot roll back a new document'; end if;
  v_title := trim(coalesce(v_values->>'title',v_doc.title,''));
  if v_title = '' or length(v_title) > 300 then raise exception 'Document title required'; end if;
  v_slug := trim(coalesce(nullif(v_values->>'slug',''),v_doc.slug,
    trim(both '-' from regexp_replace(lower(v_title),'[^a-z0-9]+','-','g'))));
  if v_slug = '' then v_slug := gen_random_uuid()::text; end if;
  if p_document_id is null then
    insert into public.knowledge_base_documents
      (knowledge_base_id,category_id,title,slug,content,source_url,status,policy_expires_at,published_at,created_by,updated_by)
    values (p_base_id,nullif(v_values->>'category_id','')::uuid,v_title,v_slug,
      coalesce(v_values->>'content',''),nullif(v_values->>'source_url',''),
      coalesce(v_values->>'status','draft'),nullif(v_values->>'policy_expires_at','')::timestamptz,
      case when v_values->>'status' = 'published' then now() else null end,auth.uid(),auth.uid())
    returning * into v_doc;
    v_action := 'created';
  else
    update public.knowledge_base_documents set
      title = v_title, slug = v_slug, content = coalesce(v_values->>'content',v_doc.content),
      category_id = case when v_values ? 'category_id' then nullif(v_values->>'category_id','')::uuid else v_doc.category_id end,
      source_url = case when v_values ? 'source_url' then nullif(v_values->>'source_url','') else v_doc.source_url end,
      status = coalesce(v_values->>'status',v_doc.status),
      policy_expires_at = case when v_values ? 'policy_expires_at' then nullif(v_values->>'policy_expires_at','')::timestamptz else v_doc.policy_expires_at end,
      version = v_doc.version + 1, updated_by = auth.uid(),
      published_at = case when coalesce(v_values->>'status',v_doc.status) = 'published'
        then coalesce(v_doc.published_at,now()) else v_doc.published_at end
    where id = p_document_id returning * into v_doc;
    v_action := case when p_rollback_version is null then 'updated' else 'rolled_back' end;
  end if;
  v_note := coalesce(nullif(v_values->>'change_note',''),
    case when p_rollback_version is null then v_action else 'Rollback to version ' || p_rollback_version end);
  insert into public.knowledge_base_versions
    (knowledge_base_id,document_id,version,snapshot,change_note,created_by)
    values (p_base_id,v_doc.id,v_doc.version,to_jsonb(v_doc),v_note,auth.uid());
  insert into public.knowledge_base_audit_logs
    (knowledge_base_id,entity_type,entity_id,action,actor_id,metadata)
    values (p_base_id,'document',v_doc.id,v_action,auth.uid(),
      jsonb_build_object('version',v_doc.version,'rollbackVersion',p_rollback_version));
  return to_jsonb(v_doc);
end $$;

create or replace function public.crm_save_knowledge_faq(
  p_base_id uuid, p_faq_id uuid, p_values jsonb, p_rollback_version integer default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_faq public.knowledge_base_faqs%rowtype;
  v_values jsonb := coalesce(p_values,'{}'::jsonb);
  v_snapshot jsonb;
  v_question text;
  v_note text;
  v_action text;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.knowledge_bases where id = p_base_id) then
    raise exception 'Knowledge base not found';
  end if;
  if p_faq_id is not null then
    select * into v_faq from public.knowledge_base_faqs
      where id = p_faq_id and knowledge_base_id = p_base_id for update;
    if not found then raise exception 'FAQ not found'; end if;
    if p_rollback_version is not null then
      select snapshot into v_snapshot from public.knowledge_base_versions
        where knowledge_base_id = p_base_id and faq_id = p_faq_id
          and version = p_rollback_version order by created_at desc limit 1;
      if v_snapshot is null then raise exception 'Version not found'; end if;
      v_values := v_snapshot || v_values;
    end if;
  elsif p_rollback_version is not null then raise exception 'Cannot roll back a new FAQ'; end if;
  v_question := trim(coalesce(v_values->>'question',v_faq.question,''));
  if v_question = '' or length(v_question) > 1000 then raise exception 'FAQ question required'; end if;
  if p_faq_id is null then
    insert into public.knowledge_base_faqs
      (knowledge_base_id,category_id,question,answer,status,policy_expires_at,sort_order,published_at,created_by,updated_by)
    values (p_base_id,nullif(v_values->>'category_id','')::uuid,v_question,
      coalesce(v_values->>'answer',''),coalesce(v_values->>'status','draft'),
      nullif(v_values->>'policy_expires_at','')::timestamptz,
      coalesce((v_values->>'sort_order')::integer,0),
      case when v_values->>'status' = 'published' then now() else null end,auth.uid(),auth.uid())
    returning * into v_faq;
    v_action := 'created';
  else
    update public.knowledge_base_faqs set
      question = v_question, answer = coalesce(v_values->>'answer',v_faq.answer),
      category_id = case when v_values ? 'category_id' then nullif(v_values->>'category_id','')::uuid else v_faq.category_id end,
      status = coalesce(v_values->>'status',v_faq.status),
      policy_expires_at = case when v_values ? 'policy_expires_at' then nullif(v_values->>'policy_expires_at','')::timestamptz else v_faq.policy_expires_at end,
      sort_order = coalesce((v_values->>'sort_order')::integer,v_faq.sort_order),
      version = v_faq.version + 1, updated_by = auth.uid(),
      published_at = case when coalesce(v_values->>'status',v_faq.status) = 'published'
        then coalesce(v_faq.published_at,now()) else v_faq.published_at end
    where id = p_faq_id returning * into v_faq;
    v_action := case when p_rollback_version is null then 'updated' else 'rolled_back' end;
  end if;
  v_note := coalesce(nullif(v_values->>'change_note',''),
    case when p_rollback_version is null then v_action else 'Rollback to version ' || p_rollback_version end);
  insert into public.knowledge_base_versions
    (knowledge_base_id,faq_id,version,snapshot,change_note,created_by)
    values (p_base_id,v_faq.id,v_faq.version,to_jsonb(v_faq),v_note,auth.uid());
  insert into public.knowledge_base_audit_logs
    (knowledge_base_id,entity_type,entity_id,action,actor_id,metadata)
    values (p_base_id,'faq',v_faq.id,v_action,auth.uid(),
      jsonb_build_object('version',v_faq.version,'rollbackVersion',p_rollback_version));
  return to_jsonb(v_faq);
end $$;

revoke all on function public.crm_save_knowledge_document(uuid,uuid,jsonb,integer) from public;
revoke all on function public.crm_save_knowledge_faq(uuid,uuid,jsonb,integer) from public;
grant execute on function public.crm_save_knowledge_document(uuid,uuid,jsonb,integer) to authenticated;
grant execute on function public.crm_save_knowledge_faq(uuid,uuid,jsonb,integer) to authenticated;
