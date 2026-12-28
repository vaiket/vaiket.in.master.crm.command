// Builds the committed release source without local .env files or server credentials.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "dotenv";

const workspace = resolve(import.meta.dirname, "..");
if (process.versions.node !== "24.13.0") throw new Error("Clean build requires Node.js 24.13.0.");
const local = existsSync(join(workspace, ".env.local")) ? parse(readFileSync(join(workspace, ".env.local"))) : {};
const publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || local.NEXT_PUBLIC_SUPABASE_URL;
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || local.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!publicUrl || !publicKey || new URL(publicUrl).protocol !== "https:") throw new Error("Both approved public Supabase build variables are required.");
const base = tmpdir();
mkdirSync(base, { recursive: true });
const temporary = mkdtempSync(join(base, "vaiket-m09-clean-build-"));
if (!resolve(temporary).startsWith(resolve(base, "vaiket-m09-clean-build-"))) throw new Error("Unexpected build directory.");
const archive = join(temporary, "source.tar");
const source = join(temporary, "source");
mkdirSync(source);
const systemNames = ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "COMSPEC", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"];
const env = Object.fromEntries(systemNames.filter(name => process.env[name]).map(name => [name, process.env[name]]));
env.Path = [dirname(process.execPath), process.env.Path || process.env.PATH || ""].join(process.platform === "win32" ? ";" : ":");
delete env.PATH;
env.NODE_ENV = "production";
env.NEXT_PUBLIC_SUPABASE_URL = publicUrl;
env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = publicKey;
env.npm_config_audit = "false";
env.npm_config_fund = "false";
function run(program, args, cwd = workspace, childEnv = process.env) {
  const result = spawnSync(program, args, { cwd, env: childEnv, stdio: "inherit", windowsHide: true, timeout: 360_000 });
  if (result.error || result.status !== 0) throw new Error(`${program} failed: ${result.error?.message || result.status}`);
}
run("git", ["-c", `safe.directory=${workspace.replaceAll("\\", "/")}`, "archive", "--format=tar", `--output=${archive}`, "HEAD"]);
run("tar", ["-xf", archive, "-C", source]);
for (const name of [".env", ".env.local", ".env.production", ".env.production.local"])
  if (existsSync(join(source, name))) throw new Error(`Forbidden release environment file: ${name}`);
console.log(JSON.stringify({ event: "m09_clean_build_start", source: "HEAD archive", appEnvKeys: ["NODE_ENV", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"], sourceDir: source }));
if (process.platform === "win32") {
  run("cmd.exe", ["/d", "/s", "/c", "npm.cmd ci --include=dev --no-audit --no-fund"], source, env);
  run("cmd.exe", ["/d", "/s", "/c", "npm.cmd run build"], source, env);
} else {
  run("npm", ["ci", "--include=dev", "--no-audit", "--no-fund"], source, env);
  run("npm", ["run", "build"], source, env);
}
console.log(JSON.stringify({ event: "m09_clean_build_passed", source: "HEAD archive", environmentFiles: 0, serverCredentialVariables: 0 }));
