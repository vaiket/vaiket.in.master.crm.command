-- MANUAL ONLY: execute as the owning supabase_admin role or a platform superuser.
-- The current postgres connection is NOT a member of this role; ask Supabase
-- support/the platform owner to review and apply. Do not run with current access.
-- This affects only FUTURE objects created by supabase_admin in public.
begin;
alter default privileges for role supabase_admin in schema public
  revoke all on tables from public, anon;
alter default privileges for role supabase_admin in schema public
  revoke truncate, references, trigger, maintain on tables from authenticated;
commit;
