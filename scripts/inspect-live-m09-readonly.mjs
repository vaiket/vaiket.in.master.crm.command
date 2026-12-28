// M09 metadata-only Supabase inventory. No row contents, DDL, or writes.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { config as loadEnv } from "dotenv";

if (existsSync(".env.local")) loadEnv({ path: ".env.local", quiet: true });
const raw = process.env.DATABASE_URL;
if (!raw) throw new Error("DATABASE_URL is required.");
const url = new URL(raw);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname.endsWith(".supabase.co"))
  throw new Error("Only a Supabase PostgreSQL endpoint is allowed.");
const psql = process.env.PSQL_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe" : "psql");
const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || "5432", PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), PGSSLMODE: "require",
  PGOPTIONS: "-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=3000", PGCONNECT_TIMEOUT: "8" };
const sql = `
select json_build_object(
  'expected_tables', (select coalesce(json_agg(json_build_object('name',name,'present',to_regclass('public.'||name) is not null) order by name),'[]'::json)
    from unnest(array['call_attempts','provider_webhook_events','provider_inbound_sessions',
      'employee_provision_events','vobiz_webhook_receipts','ai_budget_policy','ai_budget_reservations']) name),
  'expected_functions', (select coalesce(json_agg(json_build_object('name',name,'present',to_regprocedure('public.'||name||'('||args||')') is not null) order by name),'[]'::json)
    from (values
      ('crm_admit_vobiz_call','uuid,uuid,text,uuid'),
      ('crm_finish_vobiz_start','uuid,uuid,text,text,jsonb'),
      ('crm_record_vobiz_callback','text,text,text,timestamptz,uuid,jsonb'),
      ('crm_reconcile_vobiz_state',''),
      ('crm_can_access_lead','uuid'),
      ('crm_can_access_call','uuid'),
      ('crm_can_access_conversation','uuid'),
      ('crm_get_or_create_inbound_conversation','text,text'),
      ('crm_provision_employee','uuid,uuid,text,public.app_role'),
      ('crm_reserve_ai_budget','uuid,text,text,numeric,integer'),
      ('crm_settle_ai_budget','uuid,numeric,boolean')
    ) expected(name,args)),
  'expected_indexes', (select coalesce(json_agg(json_build_object('name',name,'present',to_regclass('public.'||name) is not null) order by name),'[]'::json)
    from unnest(array['call_attempts_active_idx','provider_webhook_events_pending_idx',
      'employee_provision_events_employee_idx','vobiz_webhook_receipts_received_idx',
      'ai_budget_reservations_period_idx','ai_budget_reservations_actor_idx',
      'ai_budget_reservations_expiry_idx','recordings_checksum_idx']) name),
  'sensitive_policies', (select coalesce(json_agg(json_build_object('table',tablename,'name',policyname,'cmd',cmd,'roles',roles,'using',qual,'check',with_check) order by tablename,policyname),'[]'::json)
    from pg_policies where schemaname='public' and tablename in
      ('profiles','leads','business_profiles','ai_agents','conversations','conversation_messages','call_history','call_events','recordings')),
  'sensitive_grants', (select coalesce(json_agg(json_build_object('table',table_name,'role',grantee,'privileges',privileges) order by table_name,grantee),'[]'::json)
    from (select table_name,grantee,array_agg(privilege_type order by privilege_type) privileges
      from information_schema.role_table_grants where table_schema='public'
        and table_name in ('profiles','leads','business_profiles','ai_agents','conversations','conversation_messages','call_history','call_events','recordings')
        and grantee in ('anon','authenticated','service_role') group by table_name,grantee) grants),
  'auth_trigger', (select exists(select 1 from pg_trigger where tgname='on_auth_user_created' and not tgisinternal)),
  'consent_triggers', (select coalesce(json_agg(tgname order by tgname),'[]'::json) from pg_trigger
      where tgname in ('crm_guard_lead_consent','crm_guard_phone_consent') and not tgisinternal),
  'retention_constraints', (select coalesce(json_agg(json_build_object('name',conname,'delete_action',confdeltype,'validated',convalidated) order by conname),'[]'::json)
      from pg_constraint where conname in ('profiles_id_fkey','call_history_lead_id_fkey')),
  'ledger_present', to_regclass('supabase_migrations.schema_migrations') is not null
)`;
const run = spawnSync(psql, ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
  { env, encoding: "utf8", timeout: 25_000, windowsHide: true });
if (run.status !== 0) throw new Error(`Metadata query failed (${run.status}): ${(run.stderr || "").replace(/password=[^\s]+/gi, "password=[redacted]").slice(0, 220)}`);
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...JSON.parse(run.stdout.trim()) }));
