-- Milestone 01: additive identity, consent and Vobiz reliability foundations.
-- Apply only after reviewing deployed grants and backing up the live database.

revoke create on schema public from public, anon, authenticated;

-- An authenticated user must never be able to change their own role.
revoke update on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;

-- Keep CRM history even when an import or profile is retired.
revoke delete on public.leads, public.business_profiles, public.business_phone_numbers,
  public.conversations, public.conversation_messages from authenticated;
revoke insert, update, delete on public.call_history, public.call_events,
  public.recordings, public.call_transcripts, public.call_ai_analysis,
  public.customer_memory from authenticated;
revoke update on public.conversations, public.conversation_messages from authenticated;

-- Agent configuration and campaign execution policy are managerial actions.
drop policy if exists "staff can manage agents" on public.ai_agents;
drop policy if exists "staff can manage ai agents" on public.ai_agents;
create policy "staff read ai agents" on public.ai_agents for select to authenticated using (public.is_staff());
create policy "managers write ai agents" on public.ai_agents for all to authenticated
  using (public.is_manager()) with check (public.is_manager());
drop policy if exists "staff can manage campaigns" on public.call_campaigns;
create policy "staff read campaigns" on public.call_campaigns for select to authenticated using (public.is_staff());
create policy "managers write campaigns" on public.call_campaigns for all to authenticated
  using (public.is_manager()) with check (public.is_manager());

alter table public.leads add column if not exists contact_timezone text not null default 'Asia/Kolkata';
alter table public.leads add column if not exists contact_start_local time not null default '09:00';
alter table public.leads add column if not exists contact_end_local time not null default '18:00';
alter table public.leads add column if not exists opted_out_at timestamptz;
alter table public.business_phone_numbers add column if not exists contact_timezone text not null default 'Asia/Kolkata';
alter table public.business_phone_numbers add column if not exists contact_start_local time not null default '09:00';
alter table public.business_phone_numbers add column if not exists contact_end_local time not null default '18:00';
alter table public.business_phone_numbers add column if not exists opted_out_at timestamptz;

-- Existing profile RPCs validate staff and input. As definers they alone may
-- modify protected consent fields; direct PostgREST table writes cannot.
alter function public.crm_save_business_profile(uuid,jsonb,jsonb) security definer;
alter function public.crm_set_business_phone_consent(uuid,boolean,boolean,text) security definer;
alter function public.crm_archive_business_profile(uuid) security definer;

create or replace function public.crm_guard_lead_consent() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    if new.consented_to_call or new.consented_at is not null or new.opted_out_at is not null then
      raise exception 'Use the consent procedure' using errcode = '42501';
    end if;
  elsif (new.consented_to_call, new.consented_at, new.consent_source,
         new.do_not_contact, new.opted_out_at, new.phone) is distinct from
        (old.consented_to_call, old.consented_at, old.consent_source,
         old.do_not_contact, old.opted_out_at, old.phone) then
    raise exception 'Use the consent or profile procedure' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists crm_guard_lead_consent on public.leads;
create trigger crm_guard_lead_consent before insert or update on public.leads
for each row execute function public.crm_guard_lead_consent();

create or replace function public.crm_guard_phone_consent() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    if new.consented_to_call or new.consented_at is not null or new.opted_out_at is not null then
      raise exception 'Use the consent procedure' using errcode = '42501';
    end if;
  elsif (new.consented_to_call, new.consented_at, new.consent_source,
         new.do_not_contact, new.opted_out_at, new.phone_normalized) is distinct from
        (old.consented_to_call, old.consented_at, old.consent_source,
         old.do_not_contact, old.opted_out_at, old.phone_normalized) then
    raise exception 'Use the consent or profile procedure' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists crm_guard_phone_consent on public.business_phone_numbers;
create trigger crm_guard_phone_consent before insert or update on public.business_phone_numbers
for each row execute function public.crm_guard_phone_consent();

-- Standalone contacts need the same attributable consent path as business phones.
create or replace function public.crm_set_lead_consent(
  p_lead_id uuid, p_consented boolean, p_do_not_contact boolean, p_source text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  if p_consented is null or p_do_not_contact is null or (p_consented and p_do_not_contact)
     or length(trim(coalesce(p_source,''))) < 5 or length(p_source) > 300 then
    raise exception 'Valid consent state and evidence source are required';
  end if;
  update public.leads set consented_to_call = p_consented,
    consented_at = case when p_consented then now() else null end,
    do_not_contact = p_do_not_contact,
    opted_out_at = case when p_do_not_contact then now() else null end,
    consent_source = trim(p_source), updated_at = now()
  where id = p_lead_id and business_id is null;
  if not found then raise exception 'Standalone lead not found'; end if;
end $$;
revoke all on function public.crm_set_lead_consent(uuid,boolean,boolean,text) from public;
grant execute on function public.crm_set_lead_consent(uuid,boolean,boolean,text) to authenticated;

-- The same decision is used by manual admission and future queue claiming.
create or replace function public.crm_call_eligibility(p_phone text, p_at timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_lead public.leads%rowtype;
  v_phone public.business_phone_numbers%rowtype;
  v_archived timestamptz;
  v_local time;
  v_reason text := 'eligible';
begin
  if not public.is_staff() and auth.role() <> 'service_role' then
    raise exception 'Staff access required' using errcode = '42501';
  end if;
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then v_reason := 'invalid_phone'; end if;
  if v_reason = 'eligible' then
    select * into v_phone from public.business_phone_numbers where phone_normalized = p_phone;
    select * into v_lead from public.leads where phone = p_phone
      order by case when business_id = v_phone.business_id then 0 else 1 end, created_at limit 1;
    if v_lead.id is null then v_reason := 'lead_missing';
    elsif not public.is_manager() and auth.role() <> 'service_role'
      and v_lead.owner_id is distinct from auth.uid() then v_reason := 'lead_forbidden';
    elsif v_phone.id is not null and v_lead.business_id is distinct from v_phone.business_id then
      v_reason := 'identity_mismatch';
    elsif v_phone.id is not null then
      select deleted_at into v_archived from public.business_profiles where id = v_phone.business_id;
      if v_archived is not null then v_reason := 'business_archived'; end if;
    end if;
  end if;
  if v_reason = 'eligible' and (not v_lead.consented_to_call or v_lead.do_not_contact
      or v_lead.opted_out_at is not null or v_lead.consented_at is null
      or length(trim(coalesce(v_lead.consent_source,''))) < 5) then v_reason := 'lead_consent_missing'; end if;
  if v_reason = 'eligible' and v_phone.id is not null and
      (not v_phone.consented_to_call or v_phone.do_not_contact or v_phone.opted_out_at is not null
       or v_phone.consented_at is null or length(trim(coalesce(v_phone.consent_source,''))) < 5) then
    v_reason := 'phone_consent_missing';
  end if;
  if v_reason = 'eligible' then
    v_local := (p_at at time zone v_lead.contact_timezone)::time;
    if v_local < v_lead.contact_start_local or v_local >= v_lead.contact_end_local then
      v_reason := 'outside_contact_hours';
    end if;
  end if;
  if v_reason = 'eligible' and v_phone.id is not null then
    v_local := (p_at at time zone v_phone.contact_timezone)::time;
    if v_local < v_phone.contact_start_local or v_local >= v_phone.contact_end_local then
      v_reason := 'outside_phone_contact_hours';
    elsif v_phone.cooldown_until > p_at then v_reason := 'cooldown';
    elsif v_phone.retry_count >= 3 then v_reason := 'retry_limit'; end if;
  end if;
  if v_reason = 'eligible' and (select count(*) from public.call_history
      where lead_id = v_lead.id and started_at >= p_at - interval '24 hours') >= 3 then
    v_reason := 'daily_attempt_limit';
  end if;
  if v_reason = 'eligible' and exists (select 1 from public.call_history
      where lead_id = v_lead.id and started_at >= p_at - interval '15 minutes') then
    v_reason := 'recent_attempt_cooldown';
  end if;
  return jsonb_build_object('eligible', v_reason = 'eligible', 'reason', v_reason,
    'leadId', v_lead.id, 'businessPhoneId', v_phone.id);
end $$;
revoke all on function public.crm_call_eligibility(text,timestamptz) from public;
grant execute on function public.crm_call_eligibility(text,timestamptz) to authenticated, service_role;

alter table public.call_history add column if not exists provider_call_id text;
alter table public.call_history add column if not exists provider_state_at timestamptz;
create unique index if not exists call_history_provider_call_id_unique on public.call_history(provider_call_id)
  where provider_call_id is not null;

create table if not exists public.call_attempts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  call_history_id uuid not null unique references public.call_history(id),
  conversation_id uuid not null references public.conversations(id),
  provider text not null default 'vobiz',
  provider_call_id text unique,
  state text not null default 'reserved' check (state in ('reserved','accepted','unconfirmed','failed','completed','needs_review')),
  state_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists call_attempts_active_idx on public.call_attempts(state, created_at);
alter table public.call_attempts enable row level security;
create policy "staff read call attempts" on public.call_attempts for select to authenticated using (public.is_staff());
grant select on public.call_attempts to authenticated;
grant select, insert, update on public.call_attempts to service_role;

alter table public.call_events add column if not exists event_key text;
create unique index if not exists call_events_event_key_unique on public.call_events(event_key)
  where event_key is not null;

create or replace function public.crm_admit_vobiz_call(p_actor_id uuid, p_request_id uuid, p_phone text, p_agent_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_existing public.call_attempts%rowtype;
  v_agent public.ai_agents%rowtype;
  v_check jsonb;
  v_conversation_id uuid;
  v_history_id uuid;
  v_actor_role public.app_role;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  select role into v_actor_role from public.profiles where id = p_actor_id;
  if v_actor_role is null then raise exception 'Staff actor required' using errcode = '42501'; end if;
  if p_request_id is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('vaiket:manual-vobiz', 0));
  select * into v_existing from public.call_attempts where request_id = p_request_id;
  if found and v_existing.created_by <> p_actor_id and v_actor_role not in ('manager','admin') then
    raise exception 'Call attempt access required' using errcode = '42501';
  end if;
  if found then return jsonb_build_object('existing', true, 'state', v_existing.state,
    'callHistoryId', v_existing.call_history_id, 'conversationId', v_existing.conversation_id,
    'providerCallId', v_existing.provider_call_id); end if;
  if exists (select 1 from public.call_history where ended_at is null
      and outcome in ('initiated','ringing','answered','in-progress','provider_unconfirmed')) then
    raise exception 'Another call is active or needs reconciliation' using errcode = '55P03';
  end if;
  select * into v_agent from public.ai_agents where id = p_agent_id and active;
  if not found then raise exception 'Active AI agent required'; end if;
  v_check := public.crm_call_eligibility(p_phone, now());
  if not (v_check->>'eligible')::boolean then
    raise exception 'Call ineligible: %', v_check->>'reason' using errcode = '42501';
  end if;
  if v_actor_role = 'agent' and not exists (select 1 from public.leads
    where id = (v_check->>'leadId')::uuid and owner_id = p_actor_id) then
    raise exception 'Lead access required' using errcode = '42501';
  end if;
  insert into public.conversations(lead_id, ai_agent_id, channel, status, last_message_at)
    values ((v_check->>'leadId')::uuid, p_agent_id, 'call', 'open', now()) returning id into v_conversation_id;
  insert into public.call_history(lead_id, business_phone_id, phone, outcome, started_at)
    values ((v_check->>'leadId')::uuid, nullif(v_check->>'businessPhoneId','')::uuid,
      p_phone, 'initiated', now()) returning id into v_history_id;
  insert into public.call_attempts(request_id, call_history_id, conversation_id, created_by)
    values (p_request_id, v_history_id, v_conversation_id, p_actor_id);
  return jsonb_build_object('existing', false, 'state', 'reserved',
    'callHistoryId', v_history_id, 'conversationId', v_conversation_id,
    'leadId', v_check->>'leadId', 'businessPhoneId', v_check->>'businessPhoneId');
end $$;
revoke all on function public.crm_admit_vobiz_call(uuid,uuid,text,uuid) from public, authenticated;
grant execute on function public.crm_admit_vobiz_call(uuid,uuid,text,uuid) to service_role;

create or replace function public.crm_finish_vobiz_start(
  p_actor_id uuid, p_request_id uuid, p_state text, p_provider_call_id text default null, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.call_attempts%rowtype; v_actor_role public.app_role;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  select role into v_actor_role from public.profiles where id = p_actor_id;
  if v_actor_role is null then raise exception 'Staff actor required' using errcode = '42501'; end if;
  if p_state not in ('accepted','unconfirmed','failed') then raise exception 'Invalid start state'; end if;
  select * into v_attempt from public.call_attempts where request_id = p_request_id for update;
  if not found or (v_attempt.created_by <> p_actor_id and v_actor_role not in ('manager','admin')) then
    raise exception 'Call attempt unavailable' using errcode = '42501';
  end if;
  if v_attempt.state <> 'reserved' then
    return jsonb_build_object('state', v_attempt.state, 'providerCallId', v_attempt.provider_call_id);
  end if;
  if p_state = 'accepted' and nullif(trim(coalesce(p_provider_call_id,'')),'') is null then
    raise exception 'Provider call ID required';
  end if;
  update public.call_attempts set state = p_state, provider_call_id = nullif(p_provider_call_id,''),
    state_at = now(), updated_at = now() where id = v_attempt.id;
  if p_state = 'accepted' then
    update public.call_history set provider_call_id = p_provider_call_id where id = v_attempt.call_history_id;
    insert into public.call_events(call_history_id,event_type,event_key,payload)
      values (v_attempt.call_history_id,'vobiz.call_started','start:' || p_request_id,
        coalesce(p_payload,'{}'::jsonb) || jsonb_build_object('CallUUID',p_provider_call_id,
          'conversationId',v_attempt.conversation_id));
  elsif p_state = 'unconfirmed' then
    update public.call_history set outcome = 'provider_unconfirmed' where id = v_attempt.call_history_id;
  else
    update public.call_history set outcome = 'failed', ended_at = now() where id = v_attempt.call_history_id;
    update public.conversations set status = 'closed' where id = v_attempt.conversation_id;
  end if;
  return jsonb_build_object('state', p_state, 'providerCallId', p_provider_call_id);
end $$;
revoke all on function public.crm_finish_vobiz_start(uuid,uuid,text,text,jsonb) from public, authenticated;
grant execute on function public.crm_finish_vobiz_start(uuid,uuid,text,text,jsonb) to service_role;

create table if not exists public.provider_webhook_events (
  id uuid primary key default gen_random_uuid(), provider text not null,
  event_key text not null, provider_call_id text not null,
  status text not null, occurred_at timestamptz not null,
  call_history_id uuid references public.call_history(id),
  payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz, created_at timestamptz not null default now(),
  unique(provider,event_key)
);
create index if not exists provider_webhook_events_pending_idx on public.provider_webhook_events(processed_at, created_at);
alter table public.provider_webhook_events enable row level security;
create policy "managers read provider events" on public.provider_webhook_events for select to authenticated using (public.is_manager());
grant select on public.provider_webhook_events to authenticated;
grant select, insert, update on public.provider_webhook_events to service_role;

create or replace function public.crm_record_vobiz_callback(
  p_event_key text, p_call_id text, p_status text, p_occurred_at timestamptz,
  p_conversation_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event_id uuid;
  v_history_id uuid;
  v_attempt_id uuid;
  v_conversation_id uuid;
  v_terminal boolean;
  v_transcript text;
  v_duration integer;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  if nullif(p_event_key,'') is null or nullif(p_call_id,'') is null or p_occurred_at is null then
    raise exception 'Callback identity and time required';
  end if;
  insert into public.provider_webhook_events(provider,event_key,provider_call_id,status,occurred_at,payload)
    values ('vobiz',p_event_key,p_call_id,p_status,p_occurred_at,coalesce(p_payload,'{}'::jsonb))
    on conflict (provider,event_key) do nothing returning id into v_event_id;
  if v_event_id is null then return jsonb_build_object('duplicate',true); end if;
  select id,call_history_id,conversation_id into v_attempt_id,v_history_id,v_conversation_id from public.call_attempts
    where provider_call_id = p_call_id for update;
  if v_history_id is null then
    select id into v_history_id from public.call_history where provider_call_id = p_call_id;
  end if;
  if v_history_id is null then
    select call_history_id, nullif(payload->>'conversationId','')::uuid into v_history_id,v_conversation_id from public.call_events
      where event_type = 'vobiz.call_started' and payload->>'CallUUID' = p_call_id
      order by created_at desc limit 1;
  end if;
  if v_conversation_id is null then
    select nullif(payload->>'conversationId','')::uuid into v_conversation_id from public.call_events
      where event_type = 'vobiz.call_started' and payload->>'CallUUID' = p_call_id
      order by created_at desc limit 1;
  end if;
  if v_history_id is null then return jsonb_build_object('duplicate',false,'linked',false); end if;
  v_terminal := p_status in ('completed','hangup','failed','busy','no-answer','noanswer','canceled','cancelled','rejected');
  update public.provider_webhook_events set call_history_id = v_history_id, processed_at = now() where id = v_event_id;
  insert into public.call_events(call_history_id,event_type,event_key,payload)
    values (v_history_id,'vobiz.' || p_status,p_event_key,
      coalesce(p_payload,'{}'::jsonb) || jsonb_build_object('CallUUID',p_call_id,'conversationId',v_conversation_id));
  if v_terminal then
    if v_conversation_id is not null then
      select string_agg(case when sender = 'customer' then 'Customer' else 'Agent' end || ': ' || content, E'\n' order by created_at)
        into v_transcript from public.conversation_messages where conversation_id = v_conversation_id;
      update public.conversations set status = 'closed', last_message_at = now() where id = v_conversation_id;
    end if;
    v_duration := case when p_payload->>'Duration' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$'
      then greatest(0, (p_payload->>'Duration')::numeric::integer) else 0 end;
    update public.call_history set outcome = case when p_status = 'hangup' then 'completed' else p_status end,
      ended_at = greatest(p_occurred_at, started_at), duration_seconds = v_duration,
      transcript = coalesce(v_transcript,transcript), provider_state_at = p_occurred_at
      where id = v_history_id and (provider_state_at is null or provider_state_at <= p_occurred_at)
        and (outcome <> 'completed' or p_status in ('completed','hangup'));
    if v_attempt_id is not null then
      update public.call_attempts set state = 'completed', state_at = greatest(state_at,p_occurred_at), updated_at = now()
        where id = v_attempt_id and state <> 'completed';
    end if;
  elsif v_attempt_id is not null then
    update public.call_history set outcome = p_status, provider_state_at = p_occurred_at
      where id = v_history_id and ended_at is null and (provider_state_at is null or provider_state_at <= p_occurred_at);
  end if;
  return jsonb_build_object('duplicate',false,'linked',true,'terminal',v_terminal);
end $$;
revoke all on function public.crm_record_vobiz_callback(text,text,text,timestamptz,uuid,jsonb) from public, authenticated;
grant execute on function public.crm_record_vobiz_callback(text,text,text,timestamptz,uuid,jsonb) to service_role;

create or replace function public.crm_reconcile_vobiz_state()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event public.provider_webhook_events%rowtype;
  v_history_id uuid;
  v_attempt_id uuid;
  v_conversation_id uuid;
  v_duration integer;
  v_linked integer := 0;
  v_review integer := 0;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  for v_event in select * from public.provider_webhook_events
      where provider = 'vobiz' and processed_at is null order by occurred_at for update skip locked loop
    v_history_id := null; v_attempt_id := null; v_conversation_id := null;
    select id,call_history_id,conversation_id into v_attempt_id,v_history_id,v_conversation_id
      from public.call_attempts where provider_call_id = v_event.provider_call_id;
    if v_history_id is null then
      select id into v_history_id from public.call_history where provider_call_id = v_event.provider_call_id;
    end if;
    if v_history_id is null then
      select call_history_id, nullif(payload->>'conversationId','')::uuid
        into v_history_id,v_conversation_id from public.call_events
        where event_type = 'vobiz.call_started' and payload->>'CallUUID' = v_event.provider_call_id
        order by created_at desc limit 1;
    end if;
    if v_history_id is null then continue; end if;
    insert into public.call_events(call_history_id,event_type,event_key,payload)
      values (v_history_id,'vobiz.' || v_event.status,v_event.event_key,
        v_event.payload || jsonb_build_object('CallUUID',v_event.provider_call_id,'conversationId',v_conversation_id))
      on conflict do nothing;
    if v_event.status in ('completed','hangup','failed','busy','no-answer','noanswer','canceled','cancelled','rejected') then
      v_duration := case when v_event.payload->>'Duration' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$'
        then greatest(0,(v_event.payload->>'Duration')::numeric::integer) else 0 end;
      update public.call_history set outcome = case when v_event.status = 'hangup' then 'completed' else v_event.status end,
        ended_at = greatest(v_event.occurred_at,started_at), duration_seconds = v_duration,
        provider_state_at = v_event.occurred_at
        where id = v_history_id and (provider_state_at is null or provider_state_at <= v_event.occurred_at)
          and (outcome <> 'completed' or v_event.status in ('completed','hangup'));
      if v_conversation_id is not null then
        update public.conversations set status = 'closed', last_message_at = now() where id = v_conversation_id;
      end if;
      if v_attempt_id is not null then
        update public.call_attempts set state = 'completed', state_at = greatest(state_at,v_event.occurred_at), updated_at = now()
          where id = v_attempt_id and state <> 'completed';
      end if;
    else
      update public.call_history set outcome = v_event.status, provider_state_at = v_event.occurred_at
        where id = v_history_id and ended_at is null
          and (provider_state_at is null or provider_state_at <= v_event.occurred_at);
    end if;
    update public.provider_webhook_events set call_history_id = v_history_id, processed_at = now() where id = v_event.id;
    v_linked := v_linked + 1;
  end loop;
  update public.call_attempts set state = 'needs_review', updated_at = now()
    where (state in ('reserved','unconfirmed') and created_at < now() - interval '10 minutes')
      or (state = 'accepted' and created_at < now() - interval '3 hours');
  get diagnostics v_review = row_count;
  return jsonb_build_object('linkedEvents',v_linked,'needsReview',v_review);
end $$;
revoke all on function public.crm_reconcile_vobiz_state() from public, authenticated;
grant execute on function public.crm_reconcile_vobiz_state() to service_role;
