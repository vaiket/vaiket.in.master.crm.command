-- Forward correction after inspecting production's effective grants and policies.
-- PostgreSQL 17+ MAINTAIN is independent of the older table privileges.
revoke maintain on all tables in schema public from public, anon, authenticated;
alter default privileges in schema public revoke maintain on tables from public, anon, authenticated;

-- Server reads must work without giving the browser additional write privileges.
grant select on public.customer_contacts, public.identity_merge_candidates,
  public.lead_consent_events to service_role;

drop policy if exists "staff can manage lead activity" on public.lead_activity_events;
drop policy if exists "assigned staff manage lead activity" on public.lead_activity_events;
create policy "assigned staff manage lead activity" on public.lead_activity_events
  for all to authenticated using (public.crm_can_access_lead(lead_id))
  with check (public.crm_can_access_lead(lead_id));

drop policy if exists "staff can manage verification reviews" on public.business_verification_reviews;
drop policy if exists "assigned staff manage verification reviews" on public.business_verification_reviews;
create policy "assigned staff manage verification reviews" on public.business_verification_reviews
  for all to authenticated using (public.crm_can_access_business(business_id))
  with check (public.crm_can_access_business(business_id));

drop policy if exists "staff can manage saved lead views" on public.saved_lead_views;
drop policy if exists "owners manage saved lead views" on public.saved_lead_views;
create policy "owners manage saved lead views" on public.saved_lead_views
  for all to authenticated using (public.is_manager() or created_by = auth.uid())
  with check (public.is_manager() or (public.is_staff() and created_by = auth.uid()));

drop policy if exists "staff manage knowledge retrievals" on public.ai_knowledge_retrievals;
drop policy if exists "owners read knowledge retrievals" on public.ai_knowledge_retrievals;
create policy "owners read knowledge retrievals" on public.ai_knowledge_retrievals
  for select to authenticated using (public.is_manager() or created_by = auth.uid());
drop policy if exists "staff manage knowledge retrieval sources" on public.ai_knowledge_retrieval_sources;
drop policy if exists "owners read knowledge retrieval sources" on public.ai_knowledge_retrieval_sources;
create policy "owners read knowledge retrieval sources" on public.ai_knowledge_retrieval_sources
  for select to authenticated using (exists (select 1 from public.ai_knowledge_retrievals r
    where r.id = retrieval_id and (public.is_manager() or r.created_by = auth.uid())));

drop policy if exists "staff read call attempts" on public.call_attempts;
drop policy if exists "owners read call attempts" on public.call_attempts;
create policy "owners read call attempts" on public.call_attempts for select to authenticated
  using (public.is_manager() or created_by = auth.uid());

-- Telephony device configuration is managerial, consistent with agent/campaign settings.
drop policy if exists "staff can manage sim devices" on public.sim_devices;
drop policy if exists "staff read sim devices" on public.sim_devices;
drop policy if exists "managers manage sim devices" on public.sim_devices;
create policy "staff read sim devices" on public.sim_devices for select to authenticated
  using (public.is_staff());
create policy "managers manage sim devices" on public.sim_devices for all to authenticated
  using (public.is_manager()) with check (public.is_manager());
