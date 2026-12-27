// Run against the disposable local migration database after the SQL fixtures.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";

const database = process.env.CRM_TEST_DB_URL;
if (!database) throw new Error("CRM_TEST_DB_URL must point to a disposable local PostgreSQL test database.");
const psql = process.env.PSQL_BIN || "psql";
const run = (sql) => execFileSync(psql, [database, "-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", sql], { encoding: "utf8" });
const manager = "10000000-0000-4000-8000-000000000001";
const agent = "20000000-0000-4000-8000-000000000001";
const requests = [crypto.randomUUID(), crypto.randomUUID()];
const leads = [crypto.randomUUID(), crypto.randomUUID()];
const phones = ["+918777777771", "+918777777772"];
try {
  for (let i = 0; i < 2; i++) {
    run(`insert into public.leads(id,owner_id,name,company,phone,contact_start_local,contact_end_local)
      values ('${leads[i]}','${manager}','Concurrent local test','Local test','${phones[i]}','00:00','23:59')`);
    run(`set role authenticated; select set_config('request.jwt.claim.sub','${manager}',false);
      select public.crm_set_lead_consent('${leads[i]}',true,false,'Recorded concurrent local test consent')`);
  }
  const attempt = (index) => new Promise((resolve) => {
    const sql = `begin; set role service_role; select set_config('request.jwt.claim.role','service_role',false);
      select public.crm_admit_vobiz_call('${manager}','${requests[index]}','${phones[index]}','${agent}');
      select pg_sleep(1); commit;`;
    const child = spawn(psql, [database, "-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", sql]);
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => resolve({ code, output }));
  });
  const results = await Promise.all([attempt(0), attempt(1)]);
  assert.equal(results.filter((result) => result.code === 0).length, 1, JSON.stringify(results));
  assert.equal(results.filter((result) => result.code !== 0 && result.output.includes("Another call is active")).length, 1, JSON.stringify(results));
  const admitted = run(`select count(*) from public.call_attempts where request_id in ('${requests[0]}','${requests[1]}')`).trim();
  assert.equal(admitted, "1");
  process.stdout.write("Concurrent admission: one reservation, one blocked request.\n");
} finally {
  for (const requestId of requests) {
    try { run(`set role service_role; select set_config('request.jwt.claim.role','service_role',false);
      select public.crm_finish_vobiz_start('${manager}','${requestId}','failed',null,'{}'::jsonb)
      where exists (select 1 from public.call_attempts where request_id = '${requestId}' and state = 'reserved')`); }
    catch { /* The other request was never admitted. */ }
  }
}
