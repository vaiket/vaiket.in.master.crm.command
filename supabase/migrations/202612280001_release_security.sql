-- Remove privileges that bypass row policies, including inherited PUBLIC grants.
revoke create on schema public from public, anon, authenticated;
revoke all on all tables in schema public from public, anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
alter default privileges in schema public revoke all on tables from public, anon;
alter default privileges in schema public revoke truncate, references, trigger on tables from authenticated;

-- A caller must not forge another employee's conversation ownership.
drop policy if exists "staff create conversations" on public.conversations;
create policy "staff create conversations" on public.conversations for insert to authenticated
  with check (public.is_staff() and created_by = auth.uid()
    and (lead_id is null or public.crm_can_access_lead(lead_id)));

-- Internal tables are service-only even with inherited/default Supabase grants.
revoke all on public.call_attempts, public.provider_inbound_sessions,
  public.vobiz_webhook_receipts, public.employee_provision_events,
  public.ai_budget_policy, public.ai_budget_reservations from public, anon;

-- Fail closed if any existing public table escapes RLS.
do $$ declare t record; begin
  for t in select c.oid::regclass as name from pg_class c
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity
  loop
    raise exception 'RLS missing on %. Enable and review policies before release.', t.name;
  end loop;
end $$;
