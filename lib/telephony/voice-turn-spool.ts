import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createAdminClient } from "../supabase/admin";

export type VoiceTurnJob = {
  id: string;
  kind: "customer" | "assistant";
  callId: string;
  conversationId: string;
  text: string;
  language?: string | null;
  greeting?: boolean;
  captureTranscript: boolean;
  provider: string;
  latency?: Record<string, number | null>;
  trace?: Record<string, number>;
  cost?: { sttSeconds: number; sttUsd: number; llmUsd: number; sarvamInr: number; promptTokens: number; completionTokens: number; ttsCharacters: number };
};

class VoiceTurnPersistenceError extends Error {
  constructor(readonly stage: string, readonly code: string) { super("Voice turn persistence failed."); }
}

export function voiceTurnSpoolDirectory() {
  const directory = process.env.VOBIZ_TURN_SPOOL_DIR?.trim() || (process.env.NODE_ENV === "production" ? "" : ".runtime/voice-turn-spool");
  if (!directory || (process.env.NODE_ENV === "production" && !isAbsolute(directory))) throw new Error("VOBIZ_TURN_SPOOL_DIR must be a persistent absolute path in production.");
  return directory;
}

export function stableVoiceTurnId(id: string, suffix: string) {
  const hash = createHash("sha256").update(`${id}:${suffix}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let enqueueTail: Promise<void> = Promise.resolve();
function spoolLimitBytes() {
  const value = Number(process.env.VOBIZ_TURN_SPOOL_MAX_BYTES ?? 536_870_912);
  if (!Number.isSafeInteger(value) || value < 32_000) throw new Error("VOBIZ_TURN_SPOOL_MAX_BYTES must be at least 32,000 bytes.");
  return value;
}

export async function voiceTurnSpoolStats(directory = voiceTurnSpoolDirectory()) {
  let names: string[];
  try { names = await readdir(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { files: 0, bytes: 0, pendingJobs: 0 }; throw error; }
  let bytes = 0;
  let pendingJobs = 0;
  for (const name of names) {
    if (!name.endsWith(".turn") && !name.endsWith(".tmp")) continue;
    try { bytes += (await stat(join(directory, name))).size; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (name.endsWith(".turn")) pendingJobs++;
  }
  return { files: names.filter(name => name.endsWith(".turn") || name.endsWith(".tmp")).length, bytes, pendingJobs };
}

export function enqueueVoiceTurn(job: Omit<VoiceTurnJob, "id"> & { id?: string }) {
  const task = enqueueTail.then(() => writeVoiceTurn(job));
  enqueueTail = task.then(() => undefined, () => undefined);
  return task;
}

async function writeVoiceTurn(job: Omit<VoiceTurnJob, "id"> & { id?: string }) {
  const directory = voiceTurnSpoolDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const item: VoiceTurnJob = { ...job, id: job.id ?? randomUUID() };
  if (!/^[\da-f-]{36}$/i.test(item.id) || !item.conversationId || !item.callId || item.text.length > 10000) throw new Error("Invalid voice turn persistence job.");
  const bytes = Buffer.from(JSON.stringify(item), "utf8");
  if (bytes.length > 32_000) throw new Error("Voice turn persistence job is too large.");
  const spool = await voiceTurnSpoolStats(directory);
  if (spool.bytes + bytes.length > spoolLimitBytes()) throw new Error("Voice turn spool disk limit reached.");
  const destination = join(directory, `${Date.now()}-${item.id}.turn`);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try { await file.writeFile(bytes); await file.sync(); }
  finally { await file.close(); }
  await rename(temporary, destination);
  return item;
}

async function persistVoiceTurn(job: VoiceTurnJob) {
  const admin = createAdminClient();
  if (!admin) throw new VoiceTurnPersistenceError("database", "database_unconfigured");
  const started = await admin.from("call_events").select("call_history_id").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", job.callId).maybeSingle();
  if (started.error) throw new VoiceTurnPersistenceError("call_link", "lookup_failed");
  if (job.captureTranscript) {
    const message = await admin.from("conversation_messages").upsert({
      id: stableVoiceTurnId(job.id, "message"), conversation_id: job.conversationId,
      sender: job.kind === "customer" ? "customer" : "ai", content: job.text,
      provider: job.provider, external_id: job.callId,
    }, { onConflict: "id", ignoreDuplicates: true });
    if (message.error) throw new VoiceTurnPersistenceError("transcript", "message_insert_failed");
    const event = await admin.from("call_events").upsert({
      id: stableVoiceTurnId(job.id, "transcript"), call_history_id: started.data?.call_history_id ?? null,
      event_type: "vobiz.transcript", payload: { CallUUID: job.callId, conversationId: job.conversationId,
        speaker: job.kind === "customer" ? "customer" : "agent", text: job.text, ...(job.language ? { language: job.language } : {}) },
    }, { onConflict: "id", ignoreDuplicates: true });
    if (event.error) throw new VoiceTurnPersistenceError("transcript", "event_insert_failed");
  }
  if (job.kind === "assistant" && job.latency && job.cost) {
    const latency = await admin.from("call_events").upsert({
      id: stableVoiceTurnId(job.id, "latency"), call_history_id: started.data?.call_history_id ?? null,
      event_type: "vobiz.ai_latency", payload: { CallUUID: job.callId, conversationId: job.conversationId, model: "openai/gpt-oss-20b", ...job.latency, trace: job.trace ?? {} },
    }, { onConflict: "id", ignoreDuplicates: true });
    if (latency.error) throw new VoiceTurnPersistenceError("latency", "event_insert_failed");
    const cost = await admin.from("call_events").upsert({
      id: stableVoiceTurnId(job.id, "cost"), call_history_id: started.data?.call_history_id ?? null,
      event_type: "vobiz.ai_cost", payload: { CallUUID: job.callId, conversationId: job.conversationId,
        stt: { audioSeconds: job.cost.sttSeconds, costUsd: job.cost.sttUsd },
        llm: { inputTokens: job.cost.promptTokens, outputTokens: job.cost.completionTokens, costUsd: job.cost.llmUsd },
        tts: { characters: job.cost.ttsCharacters, currency: "INR", cost: job.cost.sarvamInr },
        groqTotalUsd: job.cost.sttUsd + job.cost.llmUsd, sarvamTotalInr: job.cost.sarvamInr,
        pricingBasis: "configured or public pay-as-you-go estimate" },
    }, { onConflict: "id", ignoreDuplicates: true });
    if (cost.error) throw new VoiceTurnPersistenceError("cost", "event_insert_failed");
  }
  // A delayed spool retry must never reopen a call already closed by a hangup or CDR.
  const conversation = await admin.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", job.conversationId);
  if (conversation.error) throw new VoiceTurnPersistenceError("conversation", "activity_update_failed");
}

let draining = false;
export async function deliverVoiceTurns(deliver: (job: VoiceTurnJob) => Promise<void> = persistVoiceTurn) {
  if (draining) return { delivered: 0, pending: 0 };
  draining = true;
  try {
    const directory = voiceTurnSpoolDirectory();
    let names: string[];
    try { names = (await readdir(directory)).filter(name => name.endsWith(".turn")).sort(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { delivered: 0, pending: 0 }; throw error; }
    let delivered = 0;
    const failureCounts: Record<string, number> = {};
    for (const name of names) {
      const path = join(directory, name);
      try {
        const job = JSON.parse(await readFile(path, "utf8")) as VoiceTurnJob;
        if (!job.id || !job.callId || !job.conversationId || !["customer", "assistant"].includes(job.kind)) throw new Error("Invalid voice turn spool item.");
        await deliver(job);
        await unlink(path).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
        delivered++;
      } catch (error) {
        const stage = error instanceof VoiceTurnPersistenceError ? error.stage : "spool";
        const code = error instanceof VoiceTurnPersistenceError ? error.code : "delivery_failed";
        const key = `${stage}:${code}`;
        failureCounts[key] = (failureCounts[key] ?? 0) + 1;
        console.error(JSON.stringify({ level: "error", event: "voice_turn_delivery_pending", stage, code }));
      }
    }
    return { delivered, pending: names.length - delivered, failureCounts };
  } finally { draining = false; }
}
