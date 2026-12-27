-- Restrict sensitive customer communication records and centralize queue eligibility.
alter table public.conversations add column if not exists created_by uuid default auth.uid()
  references public.profiles(id) on delete set null;
create or replace function public.crm_can_access_lead(p_lead_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_manager() or exists (
    select 1 from public.leads where id = p_lead_id and owner_id = auth.uid());
$$;
create or replace function public.crm_can_access_call(p_call_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_manager() or exists (
    select 1 from public.call_history h left join public.leads l on l.id = h.lead_id
    left join public.call_attempts a on a.call_history_id = h.id
    where h.id = p_call_id and (l.owner_id = auth.uid() or a.created_by = auth.uid()));
$$;
create or replace function public.crm_can_access_conversation(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_manager() or exists (
    select 1 from public.conversations c left join public.leads l on l.id = c.lead_id
    left join public.call_attempts a on a.conversation_id = c.id
    where c.id = p_conversation_id and (l.owner_id = auth.uid()
      or a.created_by = auth.uid() or c.created_by = auth.uid()));
$$;
revoke all on function public.crm_can_access_lead(uuid), public.crm_can_access_call(uuid),
  public.crm_can_access_conversation(uuid) from public;
grant execute on function public.crm_can_access_lead(uuid), public.crm_can_access_call(uuid),
  public.crm_can_access_conversation(uuid) to authenticated;

drop policy if exists "staff can manage history" on public.call_history;
create policy "assigned staff read call history" on public.call_history for select to authenticated
  using (public.crm_can_access_call(id));
drop policy if exists "staff can read recordings" on public.recordings;
drop policy if exists "staff can create recordings" on public.recordings;
drop policy if exists "staff can update recordings" on public.recordings;
create policy "assigned staff read recordings" on public.recordings for select to authenticated
  using ((call_history_id is not null and public.crm_can_access_call(call_history_id))
    or (call_history_id is null and lead_id is not null and public.crm_can_access_lead(lead_id)));
drop policy if exists "staff can manage transcripts" on public.call_transcripts;
create policy "assigned staff read transcripts" on public.call_transcripts for select to authenticated
  using (public.crm_can_access_call(call_history_id));
drop policy if exists "staff can manage call analysis" on public.call_ai_analysis;
create policy "assigned staff read call analysis" on public.call_ai_analysis for select to authenticated
  using (public.crm_can_access_call(call_history_id));
drop policy if exists "staff can manage customer memory" on public.customer_memory;
create policy "assigned staff read customer memory" on public.customer_memory for select to authenticated
  using (public.crm_can_access_lead(lead_id));
drop policy if exists "staff can manage call events" on public.call_events;
create policy "assigned staff read call events" on public.call_events for select to authenticated
  using ((call_history_id is not null and public.crm_can_access_call(call_history_id))
    or (call_history_id is null and public.crm_can_access_conversation(
      case when payload->>'conversationId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        then (payload->>'conversationId')::uuid else null end)));
drop policy if exists "staff can manage conversations" on public.conversations;
create policy "assigned staff read conversations" on public.conversations for select to authenticated
  using (public.crm_can_access_conversation(id));
create policy "staff create conversations" on public.conversations for insert to authenticated
  with check (public.is_staff() and (lead_id is null or public.crm_can_access_lead(lead_id)));
drop policy if exists "staff can manage conversation messages" on public.conversation_messages;
create policy "assigned staff read messages" on public.conversation_messages for select to authenticated
  using (public.crm_can_access_conversation(conversation_id));
create policy "assigned staff create messages" on public.conversation_messages for insert to authenticated
  with check (public.crm_can_access_conversation(conversation_id));

-- Provider answer callbacks can be repeated before the call-start RPC finishes.
create table if not exists public.provider_inbound_sessions (
  provider text not null,
  provider_call_id text not null,
  conversation_id uuid not null references public.conversations(id),
  created_at timestamptz not null default now(),
  primary key (provider, provider_call_id)
);
alter table public.provider_inbound_sessions enable row level security;
grant select, insert on public.provider_inbound_sessions to service_role;
create or replace function public.crm_get_or_create_inbound_conversation(p_provider text, p_call_id text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  if p_provider <> 'vobiz' or p_call_id !~ '^[a-zA-Z0-9_-]{8,100}$' then raise exception 'Invalid provider call'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inbound:' || p_provider || ':' || p_call_id,0));
  select conversation_id into v_id from public.provider_inbound_sessions
    where provider = p_provider and provider_call_id = p_call_id;
  if v_id is not null then return v_id; end if;
  insert into public.conversations(lead_id,channel,status,last_message_at)
    values (null,'call','open',now()) returning id into v_id;
  insert into public.provider_inbound_sessions(provider,provider_call_id,conversation_id)
    values (p_provider,p_call_id,v_id);
  return v_id;
end $$;
revoke all on function public.crm_get_or_create_inbound_conversation(text,text) from public;
grant execute on function public.crm_get_or_create_inbound_conversation(text,text) to service_role;

revoke insert, update, delete on public.call_queue_items from authenticated;
drop policy if exists "staff can manage queue" on public.call_queue_items;
create policy "staff read queue" on public.call_queue_items for select to authenticated
  using (public.is_manager() or public.crm_can_access_lead(lead_id));
create or replace function public.crm_enqueue_eligible_leads(p_campaign_id uuid, p_lead_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_lead public.leads%rowtype; v_check jsonb; v_added integer := 0; v_skipped integer := 0;
begin
  if not public.is_manager() then raise exception 'Manager access required' using errcode = '42501'; end if;
  if coalesce(array_length(p_lead_ids,1),0) > 500 then raise exception 'Queue batch exceeds 500 leads'; end if;
  if not exists (select 1 from public.call_campaigns where id = p_campaign_id) then raise exception 'Campaign not found'; end if;
  for v_lead in select * from public.leads where id = any(p_lead_ids) loop
    v_check := public.crm_call_eligibility(v_lead.phone, now());
    if (v_check->>'eligible')::boolean and (v_check->>'leadId')::uuid = v_lead.id then
      insert into public.call_queue_items(campaign_id,lead_id,business_phone_id)
        values (p_campaign_id,v_lead.id,nullif(v_check->>'businessPhoneId','')::uuid)
        on conflict (campaign_id,lead_id) do nothing;
      if found then v_added := v_added + 1; else v_skipped := v_skipped + 1; end if;
    else v_skipped := v_skipped + 1; end if;
  end loop;
  return jsonb_build_object('added',v_added,'skipped',v_skipped);
end $$;
revoke all on function public.crm_enqueue_eligible_leads(uuid,uuid[]) from public;
grant execute on function public.crm_enqueue_eligible_leads(uuid,uuid[]) to authenticated;

create or replace function public.crm_smart_list_counts(p_inactive_days integer default 30)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with leads_with_eligibility as (
    select l.*, case when l.phone is not null and l.consented_to_call
      and not l.do_not_contact and l.opted_out_at is null and l.consented_at is not null
      then public.crm_call_eligibility(l.phone,now())
      else '{"eligible":false}'::jsonb end as decision from public.leads l
    where public.is_staff() and (public.is_manager() or l.owner_id = auth.uid())
  )
  select jsonb_build_object(
    'fresh',count(*) filter (where created_at >= now() - interval '7 days'),
    'verification_pending',count(*) filter (where business_id is not null and exists
      (select 1 from public.business_profiles b where b.id = business_id and b.verification_status = 'unverified')),
    'ready_to_call',count(*) filter (where (decision->>'eligible')::boolean and (decision->>'leadId')::uuid = id),
    'hot',count(*) filter (where status::text in ('interested','qualified')),
    'followups',count(*) filter (where exists (select 1 from public.follow_ups f where f.lead_id = id and f.completed_at is null and f.due_at <= now())),
    'retries',count(*) filter (where exists (select 1 from public.call_queue_items q where q.lead_id = id and q.status = 'retry_scheduled')),
    'inactive',count(*) filter (where coalesce(last_activity_at,created_at) < now() - make_interval(days => greatest(1,least(coalesce(p_inactive_days,30),3650)))),
    'invalid',count(*) filter (where phone is null or phone !~ '^\+[1-9][0-9]{7,14}$'),
    'dnc',count(*) filter (where do_not_contact)
  ) from leads_with_eligibility;
$$;
revoke all on function public.crm_smart_list_counts(integer) from public;
grant execute on function public.crm_smart_list_counts(integer) to authenticated;
