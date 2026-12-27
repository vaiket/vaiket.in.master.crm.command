// Read-only inventory. Emits schema metadata and counts, never row contents or credentials.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { config as loadEnv } from "dotenv";

if (existsSync(".env.local")) loadEnv({ path: ".env.local", quiet: true });
const raw = process.env.DATABASE_URL;
if (!raw) throw new Error("DATABASE_URL is required for a live read-only inventory.");
const url = new URL(raw);
if (!url.hostname.endsWith(".supabase.co") || !["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Only a Supabase PostgreSQL endpoint is allowed.");
const psql = process.env.PSQL_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe" : "psql");
const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || "5432", PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), PGSSLMODE: "require",
  PGOPTIONS: "-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=3000", PGCONNECT_TIMEOUT: "8" };
function query(statement) {
  const result = spawnSync(psql, ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", statement],
    { env, encoding: "utf8", timeout: 25_000, windowsHide: true });
  if (result.status !== 0) throw new Error(`Read-only database query failed (${result.status}): ${(result.stderr || "").replace(/password=[^\s]+/gi, "password=[redacted]").slice(0, 320)}`);
  return result.stdout.trim();
}
const migrationFiles = readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort();
const result = JSON.parse(query(`select json_build_object(
  'counts', json_build_object('auth_users',(select count(*) from auth.users),'profiles',(select count(*) from public.profiles),
    'leads',(select count(*) from public.leads),'business_profiles',(select count(*) from public.business_profiles),
    'business_phone_numbers',(select count(*) from public.business_phone_numbers),'conversations',(select count(*) from public.conversations),
    'conversation_messages',(select count(*) from public.conversation_messages),'call_history',(select count(*) from public.call_history),
    'call_events',(select count(*) from public.call_events),'recordings',(select count(*) from public.recordings)),
  'tables',(select coalesce(json_agg(json_build_object('name',c.relname,'rls',c.relrowsecurity) order by c.relname),'[]'::json)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')),
  'functions',(select coalesce(json_agg(p.proname order by p.proname),'[]'::json) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'),
  'policy_count',(select count(*) from pg_policies where schemaname='public'),
  'index_count',(select count(*) from pg_indexes where schemaname='public'),
  'broad_grant_count',(select count(*) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated') and privilege_type='TRUNCATE'),
  'migration_ledger_present',to_regclass('supabase_migrations.schema_migrations') is not null,
  'auto_profile_trigger',(select exists(select 1 from pg_trigger where tgname='on_auth_user_created' and not tgisinternal)),
  'constraints',(select coalesce(json_agg(json_build_object('name',conname,'delete_action',confdeltype) order by conname),'[]'::json) from pg_constraint where conname in ('profiles_id_fkey','call_history_lead_id_fkey'))
)`));
result.checkedAt = new Date().toISOString();
result.repoMigrationCount = migrationFiles.length;
result.migrationStatus = result.migration_ledger_present ? "ledger present; inspect versions separately" : "ledger absent; applied versions cannot be verified";
process.stdout.write(JSON.stringify(result));
