-- Run after reconciliation as postgres. All result sets below must be empty.
select grantee, table_name, privilege_type from information_schema.table_privileges
where table_schema='public' and
  (grantee in ('PUBLIC','anon') or
   (grantee='authenticated' and privilege_type in ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN')));
select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity;
select tgname from pg_trigger where tgrelid='auth.users'::regclass
and tgname='on_auth_user_created';
select conname from pg_constraint where conname in ('profiles_id_fkey','call_history_lead_id_fkey')
and (confdeltype <> 'r' or not convalidated);
select id from public.ai_budget_policy where enabled;
-- Inspect EVERY remaining policy. Unknown permissive policies combine with OR
-- and can defeat assignment isolation; stop if they allow broad staff access.
select tablename, policyname, cmd, qual, with_check from pg_policies
where schemaname='public' order by tablename, policyname;
-- Review defaults for every creating role. Apply matching ALTER DEFAULT PRIVILEGES
-- as that owner if another owner besides the SQL executor grants unsafe rights.
select defaclrole::regrole, defaclnamespace::regnamespace, defaclobjtype, defaclacl
from pg_default_acl;
