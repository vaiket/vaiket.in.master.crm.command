import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const expectedNode = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines.node;
const errors = [];
const edge = process.argv.includes("--edge");
if (process.argv.includes("--disabled")) {
  for (const [name, value] of Object.entries({
    TELEPHONY_DIALING_ENABLED: "false", DIALING_ENABLED: "false",
    AI_SPENDING_ENABLED: "false", AI_SPENDING_KILL_SWITCH: "true",
  })) if (process.env[name] !== value) errors.push(`${name} must be ${value} for this disabled release`);
}
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  if (existsSync(file)) errors.push(`${file} must not be present in a production release`);
}
if (process.versions.node !== expectedNode || typeof globalThis.WebSocket !== "function") errors.push(`Node.js ${expectedNode} is required`);
const required = edge ? ["VOBIZ_AUTH_TOKEN"] : ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"];
for (const name of required) if (!process.env[name]?.trim()) errors.push(`${name} is required`);
const spool = edge ? "VOBIZ_RECORDING_SPOOL_DIR" : "VOBIZ_TURN_SPOOL_DIR";
if (!process.env[spool]?.trim() || !isAbsolute(process.env[spool].trim())) errors.push(`${spool} must be an absolute persistent path`);
for (const name of ["VOBIZ_MEDIA_SECRET", "VOBIZ_CALLBACK_CONTEXT_SECRET", "VOBIZ_EDGE_SECRET"]) {
  const value = process.env[name]?.trim() ?? "";
  if (!/^[a-f0-9]{64}$/i.test(value)) errors.push(`${name} must be an independently generated 32-byte hex secret`);
}
if (new Set([process.env.VOBIZ_MEDIA_SECRET, process.env.VOBIZ_CALLBACK_CONTEXT_SECRET, process.env.VOBIZ_EDGE_SECRET]).size !== 3) errors.push("Voice secrets must be distinct");
if (process.env.VOBIZ_CRM_INTERNAL_ORIGIN !== "http://127.0.0.1:5000") errors.push("VOBIZ_CRM_INTERNAL_ORIGIN must use the loopback CRM on port 5000");
if (process.env.DIALING_ENABLED !== "false") errors.push("Legacy DIALING_ENABLED must be false");
for (const name of ["TELEPHONY_DIALING_ENABLED", "AI_SPENDING_ENABLED", "AI_SPENDING_KILL_SWITCH"]) {
  if (!["true", "false"].includes(process.env[name])) errors.push(`${name} must explicitly be true or false`);
}
if (process.env.AI_SPENDING_ENABLED === "true" && process.env.AI_SPENDING_KILL_SWITCH === "false" && !edge) {
  for (const name of ["GROQ_API_KEY", "SARVAM_API_KEY"]) if (!process.env[name]?.trim()) errors.push(`${name} is required for voice AI`);
}
if (!edge && process.env.CRM_PUBLIC_ORIGIN !== "https://command.vaiket.in") {
  errors.push("CRM_PUBLIC_ORIGIN must be https://command.vaiket.in");
}
if (!edge) try {
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (url.protocol !== "https:") errors.push("Supabase URL must use HTTPS");
} catch { errors.push("Supabase URL is invalid"); }
if (process.env.VOBIZ_MEDIA_SIMULATION !== "false") errors.push("Vobiz simulation must explicitly be disabled in production");
if (process.env.TELEPHONY_DIALING_ENABLED === "true") {
  for (const name of ["VOBIZ_AUTH_ID", "VOBIZ_AUTH_TOKEN", "VOBIZ_FROM_NUMBER", "VOBIZ_ANSWER_URL", "VOBIZ_STATUS_CALLBACK_URL", "VOBIZ_MEDIA_WS_URL", "VOBIZ_MEDIA_SECRET", "VOBIZ_CALLBACK_CONTEXT_SECRET", "VOBIZ_EDGE_SECRET"]) {
    if (!process.env[name]?.trim()) errors.push(`${name} is required when dialing is enabled`);
  }
}
for (const [name, path, protocol] of [
  ["VOBIZ_ANSWER_URL", "/api/telephony/vobiz/answer", "https:"],
  ["VOBIZ_STATUS_CALLBACK_URL", "/api/telephony/vobiz/events", "https:"],
  ["VOBIZ_MEDIA_WS_URL", "/ws", "wss:"],
]) {
  const value = process.env[name]?.trim();
  if (!value) { errors.push(`${name} is required`); continue; }
  try {
    const url = new URL(value);
    if (url.href !== `${protocol}//voice.vaiket.in${path}`) errors.push(`${name} must use ${protocol}//voice.vaiket.in${path}`);
  } catch { errors.push(`${name} is invalid`); }
}
if (errors.length) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
console.log("Production environment validation passed.");
