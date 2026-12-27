// Local-only synthetic restore rehearsal. Never accepts a remote PostgreSQL host.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const host = process.env.PG_TEST_HOST || "127.0.0.1";
const port = Number(process.env.PG_TEST_PORT || 55432);
const user = process.env.PG_TEST_USER || "postgres";
if (!["127.0.0.1", "localhost", "::1"].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(user))
  throw new Error("Restore rehearsal requires a local PostgreSQL test server.");
const binDir = process.env.PG_TEST_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
const binary = name => binDir ? join(binDir, process.platform === "win32" ? `${name}.exe` : name) : name;
const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
const source = `crm_restore_src_${suffix}`;
const target = `crm_restore_dst_${suffix}`;
const workspace = resolve(import.meta.dirname, "..");
const temporary = mkdtempSync(join(workspace, ".runtime", "restore-rehearsal-"));
const archive = join(temporary, "synthetic.dump");
const connection = ["-h", host, "-p", String(port), "-U", user];
const run = (program, args) => new Promise((done, fail) => {
  const child = spawn(binary(program), args, { cwd: workspace, shell: false, windowsHide: true,
    env: { ...process.env, PGCONNECT_TIMEOUT: "5" } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk.toString(); if (output.length > 10000) output = output.slice(-10000); });
  child.on("error", fail);
  child.on("close", code => code === 0 ? done(output) : fail(new Error(`${program} exited ${code}: ${output.trim()}`)));
});
const sql = (db, file) => run("psql", ["-X", "-v", "ON_ERROR_STOP=1", ...connection, "-d", db, "-f", file]);
const counts = db => run("psql", ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...connection, "-d", db, "-c",
  "select (select count(*) from auth.users),(select count(*) from public.profiles),(select count(*) from public.leads),(select count(*) from public.business_profiles),(select count(*) from public.conversations),(select count(*) from public.call_history),(select count(*) from public.recordings)"]);
const relationships = db => run("psql", ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...connection, "-d", db, "-c", `
  select count(*), md5(string_agg(concat_ws('|',l.name,b.company_name,h.transcript,m.content,r.original_filename), '|' order by l.id))
  from public.leads l
  join public.business_profiles b on b.id=l.business_id
  join public.call_history h on h.lead_id=l.id
  join public.recordings r on r.call_history_id=h.id and r.lead_id=l.id
  join public.conversations c on c.lead_id=l.id
  join public.conversation_messages m on m.conversation_id=c.id
  where l.id='30000000-0000-4000-8000-000000000001'`]);
let createdSource = false; let createdTarget = false;
try {
  await run("createdb", [...connection, source]); createdSource = true;
  await sql(source, join("tests", "sql", "bootstrap.sql"));
  for (const name of readdirSync(join(workspace, "supabase", "migrations")).filter(name => name.endsWith(".sql")).sort())
    await sql(source, join("supabase", "migrations", name));
  await sql(source, join("tests", "sql", "milestone02_customer_fixture.sql"));
  const before = (await counts(source)).trim();
  const sourceRelationships = (await relationships(source)).trim();
  if (!sourceRelationships.startsWith("1|")) throw new Error("Synthetic source relationships are incomplete.");
  const dumpStarted = performance.now();
  await run("pg_dump", ["-Fc", "--no-owner", "--no-acl", ...connection, "-d", source, "-f", archive]);
  const dumpMs = Math.round(performance.now() - dumpStarted);
  await run("pg_restore", ["--list", archive]);
  await run("createdb", [...connection, target]); createdTarget = true;
  const restoreStarted = performance.now();
  await run("pg_restore", ["--exit-on-error", "--no-owner", "--no-acl", ...connection, "-d", target, archive]);
  const restoreMs = Math.round(performance.now() - restoreStarted);
  const after = (await counts(target)).trim();
  const restoredRelationships = (await relationships(target)).trim();
  if (before !== after) throw new Error(`Synthetic restore counts differ: ${before} versus ${after}`);
  if (sourceRelationships !== restoredRelationships) throw new Error("Synthetic restored relationships or content differ.");
  console.log(JSON.stringify({ result: "passed", scope: "synthetic-local-only", counts: after,
    relationshipRows: 1, relationshipFingerprintMatched: true, archiveBytes: statSync(archive).size,
    dumpMs, restoreMs }));
} finally {
  if (createdTarget) await run("dropdb", [...connection, target]);
  if (createdSource) await run("dropdb", [...connection, source]);
  if (resolve(temporary).startsWith(resolve(workspace, ".runtime", "restore-rehearsal-")) && existsSync(temporary)) rmSync(temporary, { recursive: true, force: true });
}
