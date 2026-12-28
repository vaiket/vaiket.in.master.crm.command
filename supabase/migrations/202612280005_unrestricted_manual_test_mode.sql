-- The single verified manual test lead may call at any hour without per-lead
-- attempt/cooldown limits. All other eligibility and admission rules remain.
do $preflight$
begin
  if (select md5(prosrc) from pg_proc
      where oid='public.crm_manual_call_eligibility(text,timestamptz)'::regprocedure)
      is distinct from '0837696e41f12ca12bd2c82fb6a9c9c8'
    or (select md5(prosrc) from pg_proc
      where oid='public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure)
      is distinct from '524b9f90278468ffee5cd96fdfcfc4af' then
    raise exception 'Review manual test eligibility and call admission before this migration';
  end if;
  if to_regclass('public.crm_manual_test_call_exception') is null
    or to_regclass('public.ai_budget_reservations') is null then
    raise exception 'Manual test exception or AI budget schema is missing';
  end if;
end $preflight$;

create or replace function public.crm_manual_call_eligibility(
  p_phone text, p_at timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_check jsonb;
  v_lead_id uuid;
begin
  v_check := public.crm_call_eligibility(p_phone,p_at);
  if p_phone <> '+917992458570' or v_check->>'reason' not in
      ('outside_contact_hours','daily_attempt_limit','recent_attempt_cooldown') then
    return v_check;
  end if;
  v_lead_id := (v_check->>'leadId')::uuid;
  if not exists (select 1 from public.crm_manual_test_call_exception e
      join public.leads l on l.id=e.lead_id
      where e.phone=p_phone and e.lead_id=v_lead_id and e.enabled
        and l.phone=p_phone and l.business_id is null
        and v_check->>'businessPhoneId' is null) then
    return v_check;
  end if;
  return v_check || jsonb_build_object('eligible',true,'reason','manual_test_exception');
end $$;
revoke all on function public.crm_manual_call_eligibility(text,timestamptz) from public, anon;
grant execute on function public.crm_manual_call_eligibility(text,timestamptz) to authenticated, service_role;

-- This check is only a readiness hint. Admission still checks all safety rules
-- in the database transaction, including consent, DNC, ownership, and call slot.
create or replace function public.crm_ai_is_track_only_number(p_phone text)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Service role required' using errcode='42501';
  end if;
  return coalesce(p_phone='+917992458570' and exists (
    select 1 from public.crm_manual_test_call_exception e
      join public.leads l on l.id=e.lead_id
    where e.phone=p_phone and e.enabled and l.phone=e.phone and l.business_id is null
      and l.consented_to_call and l.consented_at is not null
      and length(trim(coalesce(l.consent_source,''))) >= 5
      and not l.do_not_contact and l.opted_out_at is null),false);
end $$;
revoke all on function public.crm_ai_is_track_only_number(text) from public, anon, authenticated;
grant execute on function public.crm_ai_is_track_only_number(text) to service_role;

alter table public.ai_budget_reservations
  add column track_only boolean not null default false,
  add column call_attempt_id uuid references public.call_attempts(id) on delete restrict;
alter table public.ai_budget_reservations
  add constraint ai_budget_track_only_call_check check (not track_only or call_attempt_id is not null);
create index ai_budget_reservations_call_attempt_idx
  on public.ai_budget_reservations(call_attempt_id) where call_attempt_id is not null;

-- Normal reservations exclude test-only usage, so the exception cannot consume
-- another number's organization, actor, daily, or concurrent allowance.
create or replace function public.crm_reserve_ai_budget(
  p_actor_id uuid, p_provider text, p_operation text, p_estimate_usd numeric, p_ttl_seconds integer default 180
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_policy public.ai_budget_policy%rowtype; v_org_spend numeric; v_actor_spend numeric;
  v_org_count integer; v_actor_count integer; v_org_daily integer; v_actor_daily integer; v_id uuid;
begin
  if p_provider is null or p_provider not in ('groq','openai','google-chirp','sarvam')
     or p_operation is null or length(trim(p_operation)) not between 1 and 80
     or p_estimate_usd is null or p_estimate_usd <= 0 or p_estimate_usd > 100
     or p_ttl_seconds is null or p_ttl_seconds not between 30 and 900 then
    raise exception 'Invalid AI budget request' using errcode = '22023';
  end if;
  if p_actor_id is not null and not exists(select 1 from public.profiles where id = p_actor_id) then
    raise exception 'Unknown AI actor' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(427101);
  update public.ai_budget_reservations set state='expired',
    actual_usd=case when track_only then 0 else reserved_usd end, settled_at=now()
    where state='active' and expires_at <= now();
  select * into v_policy from public.ai_budget_policy where id for update;
  if not found or not v_policy.enabled then raise exception 'AI spending disabled' using errcode = '42501'; end if;
  select coalesce(sum(case when state='active' then reserved_usd else actual_usd end),0),
    count(*) filter(where state='active'),
    count(*) filter(where created_at >= date_trunc('day',now()))
    into v_org_spend,v_org_count,v_org_daily
    from public.ai_budget_reservations where created_at >= date_trunc('month',now()) and not track_only;
  select coalesce(sum(case when state='active' then reserved_usd else actual_usd end),0),
    count(*) filter(where state='active'),
    count(*) filter(where created_at >= date_trunc('day',now()))
    into v_actor_spend,v_actor_count,v_actor_daily
    from public.ai_budget_reservations where created_at >= date_trunc('month',now())
      and actor_id is not distinct from p_actor_id and not track_only;
  if v_org_spend + p_estimate_usd > v_policy.organization_monthly_usd
     or v_actor_spend + p_estimate_usd > v_policy.actor_monthly_usd
     or v_org_count >= v_policy.organization_concurrency
     or v_actor_count >= v_policy.actor_concurrency
     or v_org_daily >= v_policy.organization_daily_requests
     or v_actor_daily >= v_policy.actor_daily_requests then
    raise exception 'AI budget or concurrency limit reached' using errcode = 'P0001';
  end if;
  insert into public.ai_budget_reservations(actor_id,provider,operation,reserved_usd,expires_at)
    values(p_actor_id,p_provider,p_operation,p_estimate_usd,now()+make_interval(secs=>p_ttl_seconds)) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.crm_reserve_ai_budget(uuid,text,text,numeric,integer) from public, anon, authenticated;
grant execute on function public.crm_reserve_ai_budget(uuid,text,text,numeric,integer) to service_role;

-- A call-scoped reservation must refer to the server-created attempt, its
-- conversation and agent, the staff actor, and its phone. The request cannot
-- opt itself into track-only mode by sending a phone or Boolean.
create or replace function public.crm_reserve_ai_budget_for_call(
  p_actor_id uuid, p_conversation_id uuid, p_agent_id uuid, p_call_id text,
  p_provider text, p_operation text, p_estimate_usd numeric, p_ttl_seconds integer default 180
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_attempt public.call_attempts%rowtype;
  v_history public.call_history%rowtype;
  v_policy public.ai_budget_policy%rowtype;
  v_id uuid;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode='42501'; end if;
  if p_conversation_id is null or p_actor_id is null or p_agent_id is null
    or nullif(trim(coalesce(p_call_id,'')),'') is null then
    raise exception 'Verified call context required' using errcode='42501';
  end if;
  select a.* into v_attempt from public.call_attempts a
      join public.conversations c on c.id=a.conversation_id
    where a.conversation_id=p_conversation_id and a.created_by=p_actor_id
      and c.ai_agent_id=p_agent_id;
  if not found then raise exception 'Call budget context mismatch' using errcode='42501'; end if;
  select h.* into v_history from public.call_history h
    join public.conversations c on c.id=p_conversation_id
    where h.id=v_attempt.call_history_id and c.lead_id=h.lead_id and h.ended_at is null
      and (p_call_id=v_attempt.provider_call_id or p_call_id=h.provider_call_id
        or (v_attempt.provider_call_id is null and h.provider_call_id is null
          and v_attempt.state='reserved'));
  if not found then raise exception 'Call budget context mismatch' using errcode='42501'; end if;
  if v_history.phone <> '+917992458570'
    or not public.crm_ai_is_track_only_number(v_history.phone)
    or not exists(select 1 from public.crm_manual_test_call_exception e
      where e.phone=v_history.phone and e.lead_id=v_history.lead_id and e.enabled) then
    return public.crm_reserve_ai_budget(p_actor_id,p_provider,p_operation,p_estimate_usd,p_ttl_seconds);
  end if;
  if p_provider is null or p_provider not in ('groq','openai','google-chirp','sarvam')
     or p_operation is null or length(trim(p_operation)) not between 1 and 80
     or p_estimate_usd is null or p_estimate_usd <= 0 or p_estimate_usd > 100
     or p_ttl_seconds is null or p_ttl_seconds not between 30 and 900 then
    raise exception 'Invalid AI budget request' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(427101);
  select * into v_policy from public.ai_budget_policy where id for update;
  if not found or not v_policy.enabled then raise exception 'AI spending disabled' using errcode='42501'; end if;
  insert into public.ai_budget_reservations
    (actor_id,provider,operation,reserved_usd,expires_at,track_only,call_attempt_id)
    values(p_actor_id,p_provider,p_operation,p_estimate_usd,
      now()+make_interval(secs=>p_ttl_seconds),true,v_attempt.id) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.crm_reserve_ai_budget_for_call(uuid,uuid,uuid,text,text,text,numeric,integer)
  from public, anon, authenticated;
grant execute on function public.crm_reserve_ai_budget_for_call(uuid,uuid,uuid,text,text,text,numeric,integer)
  to service_role;

-- A failed or expired track-only request has no confirmed charge. Successful
-- turns record the measured provider cost supplied by the caller.
create or replace function public.crm_settle_ai_budget(p_id uuid, p_actual_usd numeric, p_succeeded boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_actual_usd is null or p_actual_usd < 0 or p_actual_usd > 100 or p_succeeded is null then
    raise exception 'Invalid AI settlement' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(427101);
  update public.ai_budget_reservations r set state=case when p_succeeded then 'settled' else 'failed' end,
    actual_usd=case when r.track_only and not p_succeeded then 0 else p_actual_usd end,
    settled_at=now() where id=p_id and state='active';
  if not found then raise exception 'AI reservation not active' using errcode='P0002'; end if;
end $$;
revoke all on function public.crm_settle_ai_budget(uuid,numeric,boolean) from public, anon, authenticated;
grant execute on function public.crm_settle_ai_budget(uuid,numeric,boolean) to service_role;
