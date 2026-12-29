import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const suite = process.argv[2];
if (!["unit", "integration"].includes(suite)) {
  console.error("Choose unit or integration tests.");
  process.exit(2);
}
const directory = join("tests", suite);
const files = readdirSync(directory).filter(name => name.endsWith(".test.ts")).sort().map(name => join(directory, name));
if (!files.length) throw new Error(`No ${suite} tests found.`);
const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", ...files], { stdio: "inherit", env: process.env });
process.exit(result.status ?? 1);
