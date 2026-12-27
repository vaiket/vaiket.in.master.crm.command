import { existsSync } from "node:fs";
import { config as loadEnv } from "dotenv";

if (existsSync(".env.local")) loadEnv({ path: ".env.local", quiet: true });
const origin = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!origin || !key || new URL(origin).hostname.split(".").slice(-2).join(".") !== "supabase.co") throw new Error("Supabase public connection is required.");
const response = await fetch(`${origin}/auth/v1/settings`, { headers: { apikey: key }, signal: AbortSignal.timeout(12_000), cache: "no-store" });
if (!response.ok) throw new Error(`Auth settings request returned HTTP ${response.status}.`);
const data = await response.json();
const safe = Object.fromEntries(Object.entries(data).filter(([name,value]) =>
  typeof value === "boolean" && /signup|email|phone|anonymous|mfa/i.test(name)));
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), httpStatus: response.status, flags: safe }));
