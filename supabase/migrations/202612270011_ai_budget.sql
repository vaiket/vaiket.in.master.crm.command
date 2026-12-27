-- Proposed only. Apply after reconciling all earlier migrations and taking a verified backup.
create table public.ai_budget_policy (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  organization_monthly_usd numeric(14,6) not null default 0 check (organization_monthly_usd >= 0),
  actor_monthly_usd numeric(14,6) not null default 0 check (actor_monthly_usd >= 0),
  organization_daily_requests integer not null default 0 check (organization_daily_requests >= 0),
  actor_daily_requests integer not null default 0 check (actor_daily_requests >= 0),
  organization_concurrency integer not null default 0 check (organization_concurrency >= 0),
  actor_concurrency integer not null default 0 check (actor_concurrency >= 0),
  updated_at timestamptz not null default now()
);
insert into public.ai_budget_policy(id) values (true) on conflict do nothing;
alter table public.ai_budget_policy enable row level security;
revoke all on public.ai_budget_policy from anon, authenticated;
grant select on public.ai_budget_policy to service_role;

create table public.ai_budget_reservations (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete restrict,
  provider text not null check (provider in ('groq','openai','google-chirp','sarvam')),
  operation text not null,
  reserved_usd numeric(14,6) not null check (reserved_usd > 0),
  actual_usd numeric(14,6) not null default 0 check (actual_usd >= 0),
  state text not null default 'active' check (state in ('active','settled','failed','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  settled_at timestamptz
);
create index ai_budget_reservations_period_idx on public.ai_budget_reservations(created_at,state);
create index ai_budget_reservations_actor_idx on public.ai_budget_reservations(actor_id,created_at);
create index ai_budget_reservations_expiry_idx on public.ai_budget_reservations(expires_at) where state = 'active';
alter table public.ai_budget_reservations enable row level security;
revoke all on public.ai_budget_reservations from anon, authenticated;
grant select on public.ai_budget_reservations to service_role;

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
  update public.ai_budget_reservations set state='expired', actual_usd=reserved_usd, settled_at=now()
    where state='active' and expires_at <= now();
  select * into v_policy from public.ai_budget_policy where id for update;
  if not found or not v_policy.enabled then raise exception 'AI spending disabled' using errcode = '42501'; end if;
  select coalesce(sum(case when state='active' then reserved_usd else actual_usd end),0),
    count(*) filter(where state='active'),
    count(*) filter(where created_at >= date_trunc('day',now()))
    into v_org_spend,v_org_count,v_org_daily
    from public.ai_budget_reservations where created_at >= date_trunc('month',now());
  select coalesce(sum(case when state='active' then reserved_usd else actual_usd end),0),
    count(*) filter(where state='active'),
    count(*) filter(where created_at >= date_trunc('day',now()))
    into v_actor_spend,v_actor_count,v_actor_daily
    from public.ai_budget_reservations where created_at >= date_trunc('month',now())
      and actor_id is not distinct from p_actor_id;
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

create or replace function public.crm_settle_ai_budget(p_id uuid, p_actual_usd numeric, p_succeeded boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_actual_usd is null or p_actual_usd < 0 or p_actual_usd > 100 or p_succeeded is null then
    raise exception 'Invalid AI settlement' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(427101);
  update public.ai_budget_reservations set state=case when p_succeeded then 'settled' else 'failed' end,
    actual_usd=p_actual_usd, settled_at=now() where id=p_id and state='active';
  if not found then raise exception 'AI reservation not active' using errcode='P0002'; end if;
end $$;
revoke all on function public.crm_reserve_ai_budget(uuid,text,text,numeric,integer),
  public.crm_settle_ai_budget(uuid,numeric,boolean) from public, anon, authenticated;
grant execute on function public.crm_reserve_ai_budget(uuid,text,text,numeric,integer),
  public.crm_settle_ai_budget(uuid,numeric,boolean) to service_role;
