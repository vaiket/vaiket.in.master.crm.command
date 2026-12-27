import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

config({ path: ".env.local" });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const key = process.env.SUPABASE_SECRET_KEY?.trim();
if (!url || !key) throw new Error("Supabase connection is not configured.");
const client = createClient(url, key, { auth: { persistSession: false } });
const { count, error } = await client.from("call_history").select("id", { count: "exact", head: true })
  .is("ended_at", null).in("outcome", ["initiated", "ringing", "answered", "in-progress", "provider_unconfirmed"]);
if (error) throw new Error(`Could not verify active calls: ${error.message}`);
if (count) throw new Error(`${count} active or unconfirmed call attempt(s) exist; service restart is blocked.`);
console.log("No active or unconfirmed call attempts; service restart is safe.");
