// The database URL is supplied only by run-db-smoke.mjs for a disposable loopback database.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";

const database = process.env.CRM_TEST_DB_URL;
if (!database || !/^postgresql:\/\/[^@]+@(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/crm_smoke_[a-z0-9]+$/.test(database))
  throw new Error("Concurrent budget test requires a disposable loopback database.");
const psql = process.env.PSQL_BIN || "psql";
const run = sql => execFileSync(psql, [database, "-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", sql], { encoding: "utf8" });
run(`update public.ai_budget_policy set enabled=true, organization_monthly_usd=1,
  actor_monthly_usd=1, organization_daily_requests=100, actor_daily_requests=100,
  organization_concurrency=1, actor_concurrency=1 where id`);
const reserve = () => new Promise(resolve => {
  const sql = `begin; set role service_role;
    select public.crm_reserve_ai_budget(null,'groq','concurrent_fixture',0.1,180);
    select pg_sleep(1); commit;`;
  const child = spawn(psql, [database, "-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", sql]);
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("close", code => resolve({ code, output }));
});
const results = await Promise.all([reserve(), reserve()]);
assert.equal(results.filter(result => result.code === 0).length, 1, JSON.stringify(results));
assert.equal(results.filter(result => result.code !== 0 && result.output.includes("AI budget or concurrency limit reached")).length, 1, JSON.stringify(results));
assert.equal(run(`select count(*) from public.ai_budget_reservations where operation='concurrent_fixture'`).trim(), "1");
process.stdout.write("Concurrent AI budget: one reservation, one blocked request.\n");
