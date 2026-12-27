\set ON_ERROR_STOP on
-- Disposable local fixture only; synthetic limits and reservations.
update public.ai_budget_policy set enabled=true, organization_monthly_usd=0.030000,
  actor_monthly_usd=0.025000, organization_daily_requests=5, actor_daily_requests=4,
  organization_concurrency=1, actor_concurrency=1 where id;
set role authenticated;
do $$ begin
  begin
    perform public.crm_reserve_ai_budget(null,'groq','test',0.01,180);
    raise exception 'Authenticated user reserved AI budget';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role service_role;
select set_config('m3.first_reservation',public.crm_reserve_ai_budget(null,'groq','test',0.01,180)::text,false);
do $$ begin
  begin
    perform public.crm_reserve_ai_budget(null,'groq','test',0.01,180);
    raise exception 'Concurrent request was admitted';
  exception when raise_exception then
    if SQLERRM <> 'AI budget or concurrency limit reached' then raise; end if;
  end;
end $$;
select public.crm_settle_ai_budget(current_setting('m3.first_reservation')::uuid,0.008,true);
select set_config('m3.second_reservation',public.crm_reserve_ai_budget(null,'groq','test',0.01,180)::text,false);
do $$ begin
  begin
    perform public.crm_reserve_ai_budget(null,'groq','test',0.01,180);
    raise exception 'Monthly or concurrency limit failed';
  exception when raise_exception then
    if SQLERRM <> 'AI budget or concurrency limit reached' then raise; end if;
  end;
end $$;
reset role;
-- Expiry conservatively charges the whole reservation; it never releases an uncertain request for free.
update public.ai_budget_reservations set expires_at=now()-interval '1 second'
  where id=current_setting('m3.second_reservation')::uuid;
set role service_role;
select set_config('m3.third_reservation',public.crm_reserve_ai_budget(null,'sarvam','test',0.005,180)::text,false);
do $$ begin
  if not exists(select 1 from public.ai_budget_reservations where state='expired' and actual_usd=reserved_usd) then
    raise exception 'Expired reservation was not conservatively settled';
  end if;
end $$;
select public.crm_settle_ai_budget(current_setting('m3.third_reservation')::uuid,0.005,true);
do $$ begin
  begin
    perform public.crm_reserve_ai_budget(null,'groq','test',0.01,180);
    raise exception 'Monthly spending limit failed';
  exception when raise_exception then
    if SQLERRM <> 'AI budget or concurrency limit reached' then raise; end if;
  end;
end $$;
reset role;
-- Actor limits are independent of the organization bucket and of the inbound/system bucket.
update public.ai_budget_policy set organization_monthly_usd=1, actor_monthly_usd=0.012 where id;
select set_config('m3.actor_id',(select id::text from public.profiles limit 1),false);
set role service_role;
select set_config('m3.actor_reservation',public.crm_reserve_ai_budget(current_setting('m3.actor_id')::uuid,'groq','actor_fixture',0.01,180)::text,false);
select public.crm_settle_ai_budget(current_setting('m3.actor_reservation')::uuid,0.01,true);
do $$ begin
  begin
    perform public.crm_reserve_ai_budget(current_setting('m3.actor_id')::uuid,'groq','actor_fixture',0.005,180);
    raise exception 'Actor monthly spending limit failed';
  exception when raise_exception then
    if SQLERRM <> 'AI budget or concurrency limit reached' then raise; end if;
  end;
end $$;
reset role;
