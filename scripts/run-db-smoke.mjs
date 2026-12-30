// Cross-platform, local-only migration and customer-history smoke test.
// Creates and drops a uniquely named disposable database; never connects to Supabase.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const host = process.env.PG_TEST_HOST || "127.0.0.1";
const port = Number(process.env.PG_TEST_PORT || 55432);
const user = process.env.PG_TEST_USER || "postgres";
const database = `crm_smoke_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const full = process.argv[2] === "full";
const reconcile = process.argv[2] === "reconcile";
const cdrAfter004 = process.argv[2] === "cdr-after-004";
if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("Database smoke tests require a loopback PostgreSQL host.");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local PostgreSQL port.");
if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(user)) throw new Error("Invalid local PostgreSQL user.");

const windowsDefault = "C:\\Program Files\\PostgreSQL\\18\\bin";
const binDir = process.env.PG_TEST_BIN || (process.platform === "win32" && existsSync(windowsDefault) ? windowsDefault : "");
const binary = name => binDir ? join(binDir, process.platform === "win32" ? `${name}.exe` : name) : name;
const workspace = resolve(import.meta.dirname, "..");

function run(program, args, extraEnv = {}) {
  return new Promise((done, fail) => {
    const child = spawn(program === process.execPath ? program : binary(program), args, { cwd: workspace, shell: false, windowsHide: true,
      env: { ...process.env, ...extraEnv, PGCONNECT_TIMEOUT: "5" } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk.toString(); if (output.length > 20_000) output = output.slice(-20_000); });
    child.stderr.on("data", chunk => { output += chunk.toString(); if (output.length > 20_000) output = output.slice(-20_000); });
    child.on("error", fail);
    child.on("close", code => code === 0 ? done(output) : fail(new Error(`${program} exited ${code}: ${output.trim()}`)));
  });
}

const connection = ["-h", host, "-p", String(port), "-U", user];
const files = readdirSync(join(workspace, "supabase", "migrations"))
  .filter(name => name.endsWith(".sql")).sort()
  .map(name => join("supabase", "migrations", name));
const sqlFile = file => run("psql", ["-X", "-v", "ON_ERROR_STOP=1", ...connection, "-d", database, "-f", file]);
const eligibilityFingerprint = () => run("psql", ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...connection, "-d", database, "-c", `
  select coalesce((select md5(prosrc) from pg_proc where oid='public.crm_call_eligibility(text,timestamptz)'::regprocedure),'missing') || '|' ||
    coalesce((select md5(prosrc) from pg_proc where oid='public.crm_manual_call_eligibility(text,timestamptz)'::regprocedure),'missing') || '|' ||
    coalesce((select md5(prosrc) from pg_proc where oid='public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure),'missing')`]);

let created = false;
let legacyTestBeforeNormalMigration = false;
try {
  await run("createdb", [...connection, database]);
  created = true;
  await sqlFile(join("tests", "sql", "bootstrap.sql"));
  for (const file of files) {
    if (file.endsWith("202612300001_link_authorized_standalone_leads.sql")) {
      await sqlFile(join("tests", "sql", "add_business_existing_lead_23505_baseline.sql"));
    }
    if (file.endsWith("202612290001_normal_manual_calling.sql")) {
      if (full) {
        await sqlFile(join("tests", "sql", "manual_test_number_exception.sql"));
        legacyTestBeforeNormalMigration = true;
      }
      await sqlFile(join("tests", "sql", "manual_call_duration_baseline.sql"));
    }
    if (cdrAfter004 && file.endsWith("202612280003_vobiz_cdr_reconciliation.sql")) continue;
    if (!reconcile || !file.split(/[\\/]/).at(-1).startsWith("20261227") && !file.split(/[\\/]/).at(-1).startsWith("20261228")) await sqlFile(file);
  }
  if (cdrAfter004) {
    const before = (await eligibilityFingerprint()).trim();
    if (before.includes("missing")) throw new Error("Manual eligibility baseline is incomplete.");
    await sqlFile("supabase/migrations/202612280003_vobiz_cdr_reconciliation.sql");
    const after = (await eligibilityFingerprint()).trim();
    if (before !== after) throw new Error("CDR migration changed the existing manual test-number eligibility or admission functions.");
    await sqlFile(join("tests", "sql", "vobiz_cdr_reconciliation.sql"));
    await run("psql", ["-X", "-v", "ON_ERROR_STOP=1", ...connection, "-d", database, "-c",
      "begin; drop function public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text) restrict; commit;"]);
    if ((await eligibilityFingerprint()).trim() !== before) throw new Error("CDR rollback changed manual eligibility or admission functions.");
    const rollbackState = (await run("psql", ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...connection, "-d", database,
      "-c", "select to_regprocedure('public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text)') is null, count(*) from public.call_events where event_type='vobiz.cdr_recovered'"])).trim();
    if (rollbackState !== "t|2") throw new Error(`CDR rollback changed confirmed call history or left its function installed: ${rollbackState}`);
    console.log("PASS migration 003 after live-order 004, unchanged eligibility/admission functions, CDR terminal regression, and function-only rollback preserving two recovery events");
  }
  if (reconcile) {
    await sqlFile("supabase/sql-editor/20261228_voice_release.sql");
    await sqlFile("supabase/sql-editor/20261228_voice_release.sql");
    console.log("PASS baseline reconciliation and repeat application");
  }
  console.log(`PASS ${files.length} migrations on disposable ${database}`);
  if (cdrAfter004) {
    // This mode exercises only the production migration order and CDR fixture.
  } else if (full) {
    if (!legacyTestBeforeNormalMigration) throw new Error("The historical test-number exception regression did not run before the current migration.");
    await sqlFile(join("tests", "sql", "normal_manual_calling.sql"));
    await sqlFile(join("tests", "sql", "manual_test_number_exception.sql"));
    await sqlFile(join("tests", "sql", "milestone01_security_calls.sql"));
    await sqlFile(join("tests", "sql", "vobiz_cdr_reconciliation.sql"));
    await sqlFile(join("tests", "sql", "milestone01_import_knowledge.sql"));
    await sqlFile(join("tests", "sql", "milestone01_access_queue.sql"));
    const localEnv = { CRM_TEST_DB_URL: `postgresql://${user}@${host}:${port}/${database}`, PSQL_BIN: binary("psql") };
    await run(process.execPath, ["tests/integration/concurrent-admission.mjs"], localEnv);
    await run(process.execPath, ["scripts/generate-db-types.mjs"], localEnv);
    await sqlFile(join("tests", "sql", "ai_budget.sql"));
    await run(process.execPath, ["tests/integration/concurrent-budget.mjs"], localEnv);
    await sqlFile(join("tests", "sql", "add_business_phone_calling_integrity.sql"));
    await sqlFile(join("tests", "sql", "add_business_existing_lead_linking.sql"));
    console.log("PASS SQL permissions, preserved manual test exception, four-hour duration, Add Business existing-lead linking/phone/consent/RLS regressions, callback idempotency, queue isolation, concurrent admission, atomic AI budget, and generated types");
  } else {
    await sqlFile(join("tests", "sql", "milestone02_customer_fixture.sql"));
    await sqlFile(join("tests", "sql", "milestone01_import_knowledge.sql"));
    await sqlFile(join("tests", "sql", "production_security.sql"));
    await sqlFile(join("tests", "sql", "release_security.sql"));
    await sqlFile(join("tests", "sql", "ai_budget.sql"));
    await sqlFile(join("tests", "sql", "normal_manual_calling.sql"));
    await sqlFile(join("tests", "sql", "add_business_phone_calling_integrity.sql"));
    await sqlFile(join("tests", "sql", "add_business_existing_lead_linking.sql"));
    console.log("PASS synthetic Customer 360 fixture, import compensation, knowledge history, AI budget limits, and security boundaries");
  }
} finally {
  if (created) {
    await run("dropdb", [...connection, database]);
    console.log(`Dropped disposable ${database}`);
  }
}
