-- Additive production hardening. Existing identities, staff profiles, and call data remain intact.
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();

revoke insert, delete on public.profiles from authenticated;

-- Disable accounts for offboarding; deleting an Auth identity must not erase an employee profile.
alter table public.profiles drop constraint if exists profiles_id_fkey;
alter table public.profiles add constraint profiles_id_fkey
  foreign key (id) references auth.users(id) on delete restrict not valid;
alter table public.profiles validate constraint profiles_id_fkey;

-- Lead deletion must never silently erase call evidence.
alter table public.call_history drop constraint if exists call_history_lead_id_fkey;
alter table public.call_history add constraint call_history_lead_id_fkey
  foreign key (lead_id) references public.leads(id) on delete restrict not valid;
alter table public.call_history validate constraint call_history_lead_id_fkey;

create table if not exists public.employee_provision_events (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  employee_id uuid not null references auth.users(id) on delete restrict,
  assigned_role public.app_role not null,
  created_at timestamptz not null default now()
);
create index if not exists employee_provision_events_employee_idx
  on public.employee_provision_events(employee_id, created_at desc);
alter table public.employee_provision_events enable row level security;
revoke all on public.employee_provision_events from anon, authenticated;
grant select on public.employee_provision_events to service_role;

create or replace function public.crm_provision_employee(
  p_actor_id uuid, p_employee_id uuid, p_full_name text, p_role public.app_role
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.profiles where id = p_actor_id and role = 'admin') then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_role not in ('agent', 'manager') or length(trim(p_full_name)) not between 1 and 120 then
    raise exception 'Invalid employee role or name' using errcode = '22023';
  end if;
  insert into public.profiles(id, full_name, role) values (p_employee_id, trim(p_full_name), p_role);
  insert into public.employee_provision_events(actor_id, employee_id, assigned_role)
    values (p_actor_id, p_employee_id, p_role);
end;
$$;
revoke all on function public.crm_provision_employee(uuid, uuid, text, public.app_role) from public, anon, authenticated;
grant execute on function public.crm_provision_employee(uuid, uuid, text, public.app_role) to service_role;

create table if not exists public.vobiz_webhook_receipts (
  endpoint text not null,
  nonce_hash text not null,
  payload_hash text not null,
  received_at timestamptz not null default now(),
  primary key (endpoint, nonce_hash)
);
create index if not exists vobiz_webhook_receipts_received_idx
  on public.vobiz_webhook_receipts(received_at);
alter table public.vobiz_webhook_receipts enable row level security;
revoke all on public.vobiz_webhook_receipts from anon, authenticated;
grant select, insert on public.vobiz_webhook_receipts to service_role;
