import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

config({ path: ".env.local" });

const checks = {};
const timeout = (ms = 8000) => AbortSignal.timeout(ms);
const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};
const request = async (url, init = {}) => {
  const response = await fetch(url, { ...init, cache: "no-store", signal: timeout() });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
};
const check = async (name, fn) => {
  try { checks[name] = { ok: true, ...(await fn()) }; }
  catch (error) { checks[name] = { ok: false, error: error instanceof Error ? error.message : String(error) }; }
};

await check("vobiz", async () => {
  const id = required("VOBIZ_AUTH_ID");
  const headers = { "X-Auth-ID": id, "X-Auth-Token": required("VOBIZ_AUTH_TOKEN") };
  const base = `https://api.vobiz.ai/api/v1/Account/${encodeURIComponent(id)}`;
  const [balance, numbers] = await Promise.all([
    request(`${base}/balance/INR`, { headers }),
    request(`${base}/numbers?limit=100&offset=0`, { headers }),
  ]);
  if (balance.status !== 200 || numbers.status !== 200) throw new Error(`balance HTTP ${balance.status}; numbers HTTP ${numbers.status}`);
  const availableBalance = Number(balance.body.available_balance ?? balance.body.balance ?? 0);
  const entries = numbers.body.items ?? numbers.body.numbers ?? [];
  const caller = entries.find((entry) => String(entry.e164 ?? entry.number ?? entry.phone_number ?? "") === required("VOBIZ_FROM_NUMBER"));
  if (!caller || caller.status !== "active" || caller.voice_enabled !== true || availableBalance <= 0) {
    throw new Error("The assigned caller ID is inactive, voice is disabled, or balance is empty");
  }
  return { balanceINR: availableBalance, callerIdReady: true };
});

await check("supabase", async () => {
  const client = createClient(required("NEXT_PUBLIC_SUPABASE_URL"), required("SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
  const { count, error } = await client.from("call_history").select("id", { count: "exact", head: true })
    .is("ended_at", null).in("outcome", ["initiated", "ringing", "answered", "in-progress", "provider_unconfirmed"]);
  if (error) throw new Error(error.message);
  if (count) throw new Error(`${count} active or unconfirmed call attempt(s) must be resolved first`);
  return { activeOrUnconfirmedCalls: 0 };
});

await check("groq", async () => {
  const result = await request("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${required("GROQ_API_KEY")}` } });
  if (result.status !== 200) throw new Error(`model listing HTTP ${result.status}`);
  const names = new Set((result.body.data ?? []).map((model) => model.id));
  const chat = "openai/gpt-oss-20b";
  const stt = process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3";
  if (!names.has(chat) || !names.has(stt)) throw new Error(`required chat or STT model is unavailable (${chat}, ${stt})`);
  return { chatModel: chat, sttModel: stt };
});

await check("sarvam", async () => {
  // An empty synthesis request exercises authentication without generating billable audio.
  const result = await request("https://api.sarvam.ai/text-to-speech", {
    method: "POST", headers: { "api-subscription-key": required("SARVAM_API_KEY"), "Content-Type": "application/json" }, body: "{}",
  });
  if (![400, 422].includes(result.status)) throw new Error(`validation probe HTTP ${result.status}`);
  return { authenticatedValidationStatus: result.status };
});

await check("publicEdge", async () => {
  const answer = required("VOBIZ_ANSWER_URL");
  const url = new URL(answer);
  if (url.protocol !== "https:") throw new Error("answer URL must use HTTPS");
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "CallUUID=readiness-probe", signal: timeout(),
  });
  if (response.status !== 401) throw new Error(`unsigned webhook HTTP ${response.status}; expected 401`);
  const privatePath = await fetch(new URL("/api/health", url), { signal: timeout() });
  if (privatePath.status !== 404) throw new Error(`CRM health path is publicly reachable (HTTP ${privatePath.status})`);
  return { unsignedWebhookStatus: 401, crmPublicPathStatus: 404 };
});

await check("internalMedia", async () => {
  // An invalid payload proves the signed edge boundary is reachable without writing an event.
  const response = await fetch(`${required("VOBIZ_CRM_INTERNAL_ORIGIN")}/api/telephony/vobiz/media-event`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-vobiz-edge-secret": required("VOBIZ_EDGE_SECRET") },
    body: "{}", signal: timeout(),
  });
  if (response.status !== 400) throw new Error(`authenticated no-write probe HTTP ${response.status}`);
  return { authenticatedNoWriteStatus: 400 };
});

console.log(JSON.stringify(checks, null, 2));
if (Object.values(checks).some((result) => !result.ok)) process.exitCode = 1;
