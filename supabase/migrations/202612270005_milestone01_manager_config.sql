-- Configuration writes are managerial. Staff retain read access.
drop policy if exists "staff manage knowledge bases" on public.knowledge_bases;
create policy "staff read knowledge bases" on public.knowledge_bases for select to authenticated using (public.is_staff());
create policy "managers write knowledge bases" on public.knowledge_bases for all to authenticated using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff manage knowledge base categories" on public.knowledge_base_categories;
create policy "staff read knowledge categories" on public.knowledge_base_categories for select to authenticated using (public.is_staff());
create policy "managers write knowledge categories" on public.knowledge_base_categories for all to authenticated using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff manage knowledge base tags" on public.knowledge_base_tags;
create policy "staff read knowledge tags" on public.knowledge_base_tags for select to authenticated using (public.is_staff());
create policy "managers write knowledge tags" on public.knowledge_base_tags for all to authenticated using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff manage knowledge base document tags" on public.knowledge_base_document_tags;
create policy "staff read document tags" on public.knowledge_base_document_tags for select to authenticated using (public.is_staff());
create policy "managers write document tags" on public.knowledge_base_document_tags for all to authenticated using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff manage agent knowledge scopes" on public.ai_agent_knowledge_scopes;
create policy "staff read agent knowledge scopes" on public.ai_agent_knowledge_scopes for select to authenticated using (public.is_staff());
create policy "managers write agent knowledge scopes" on public.ai_agent_knowledge_scopes for all to authenticated using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff can manage smart lists" on public.smart_lists;
create policy "staff read smart lists" on public.smart_lists for select to authenticated using (public.is_staff());
create policy "managers write smart lists" on public.smart_lists for all to authenticated using (public.is_manager()) with check (public.is_manager());
