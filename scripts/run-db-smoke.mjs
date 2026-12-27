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
if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("Database smoke tests require a loopback PostgreSQL host.");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local PostgreSQL port.");
if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(user)) throw new Error("Invalid local PostgreSQL user.");

const windowsDefault = "C:\\Program Files\\PostgreSQL\\18\\bin";
const binDir = process.env.PG_TEST_BIN || (process.platform === "win32" && existsSync(windowsDefault) ? windowsDefault : "");
const binary = name => binDir ? join(binDir, process.platform === "win32" ? `${name}.exe` : name) : name;
const workspace = resolve(import.meta.dirname, "..");

function run(program, args) {
  return new Promise((done, fail) => {
    const child = spawn(binary(program), args, { cwd: workspace, shell: false, windowsHide: true,
      env: { ...process.env, PGCONNECT_TIMEOUT: "5" } });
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

let created = false;
try {
  await run("createdb", [...connection, database]);
  created = true;
  await sqlFile(join("tests", "sql", "bootstrap.sql"));
  for (const file of files) await sqlFile(file);
  console.log(`PASS ${files.length} migrations on disposable ${database}`);
  await sqlFile(join("tests", "sql", "milestone02_customer_fixture.sql"));
  await sqlFile(join("tests", "sql", "milestone01_import_knowledge.sql"));
  console.log("PASS synthetic Customer 360 fixture, import compensation, and knowledge history");
} finally {
  if (created) {
    await run("dropdb", [...connection, database]);
    console.log(`Dropped disposable ${database}`);
  }
}
