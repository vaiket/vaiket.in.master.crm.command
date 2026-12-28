// Build the current tracked and untracked source without local environment files.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

const workspace = resolve(import.meta.dirname, "..");
const expectedNode = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8")).engines.node;
if (process.versions.node !== expectedNode) throw new Error(`Node.js ${expectedNode} is required.`);
const publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!publicUrl || !publicKey || new URL(publicUrl).protocol !== "https:")
  throw new Error("Set the two approved NEXT_PUBLIC_SUPABASE_* values explicitly before the clean build.");
if (!existsSync(join(workspace, "node_modules", "next"))) throw new Error("Local locked dependencies are required before the clean build.");

const git = ["-c", `safe.directory=${workspace.replaceAll("\\", "/")}`, "ls-files", "-z", "--cached", "--others", "--exclude-standard"];
const files = execFileSync("git", git, { cwd: workspace, encoding: "buffer" }).toString("utf8").split("\0").filter(Boolean);
const temporary = mkdtempSync(join(workspace, ".runtime", "clean-build-"));
const source = join(temporary, "source");
mkdirSync(source);
for (const relative of files) {
  const parts = relative.split("/");
  if (parts.includes(".git") || parts.includes(".runtime") || parts.includes("node_modules")
    || parts.some(part => /^\.env(?:\.|$)/.test(part) && part !== ".env.example"))
    throw new Error(`Release source contains a forbidden path: ${relative}`);
  const from = resolve(workspace, relative);
  if (!from.startsWith(workspace + sep) || !isAbsolute(from)) throw new Error(`Unexpected source path: ${relative}`);
  const to = join(source, relative);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}
symlinkSync(join(workspace, "node_modules"), join(source, "node_modules"), process.platform === "win32" ? "junction" : "dir");

const systemNames = ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "COMSPEC", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"];
const environment = Object.fromEntries(systemNames.filter(name => process.env[name]).map(name => [name, process.env[name]]));
environment.NODE_ENV = "production";
environment.NEXT_PUBLIC_SUPABASE_URL = publicUrl;
environment.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = publicKey;
environment.NEXT_TELEMETRY_DISABLED = "1";
console.log(JSON.stringify({ event: "clean_worktree_build_start", source, files: files.length,
  environmentFiles: 0, applicationEnvironmentKeys: ["NODE_ENV", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] }));
const command = process.platform === "win32" ? "cmd.exe" : "npm";
const args = process.platform === "win32" ? ["/d", "/s", "/c", "npm.cmd run build"] : ["run", "build"];
const result = spawnSync(command, args, { cwd: source, env: environment, stdio: "inherit", windowsHide: true, timeout: 360_000 });
if (result.error || result.status !== 0) throw new Error(`Clean worktree build failed: ${result.error?.message ?? result.status}`);
console.log(JSON.stringify({ event: "clean_worktree_build_passed", source, environmentFiles: 0 }));
