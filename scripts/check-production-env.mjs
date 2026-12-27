import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const expectedNode = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines.node;
const errors = [];
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  if (existsSync(file)) errors.push(`${file} must not be present in a production release`);
}
if (process.versions.node !== expectedNode || typeof globalThis.WebSocket !== "function") errors.push(`Node.js ${expectedNode} is required`);
const required = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"];
for (const name of required) if (!process.env[name]?.trim()) errors.push(`${name} is required`);
if (!process.env.VOBIZ_TURN_SPOOL_DIR?.trim() || !isAbsolute(process.env.VOBIZ_TURN_SPOOL_DIR.trim())) errors.push("VOBIZ_TURN_SPOOL_DIR must be an absolute persistent path");
try {
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (url.protocol !== "https:") errors.push("Supabase URL must use HTTPS");
} catch { errors.push("Supabase URL is invalid"); }
if (process.env.VOBIZ_MEDIA_SIMULATION === "true") errors.push("Vobiz simulation must be disabled in production");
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
  if (!value) continue;
  try {
    const url = new URL(value);
    if (url.protocol !== protocol || url.hostname !== "voice.vaiket.in" || url.pathname !== path || url.username || url.password) errors.push(`${name} must use ${protocol}//voice.vaiket.in${path}`);
  } catch { errors.push(`${name} is invalid`); }
}
if (errors.length) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
console.log("Production environment validation passed.");
