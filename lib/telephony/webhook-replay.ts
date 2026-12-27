import { createHash } from "node:crypto";
import { createAdminClient } from "../supabase/admin";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Exact provider retries are allowed; a signed nonce with different content is rejected. */
export async function checkWebhookReplay(request: Request, endpoint: "answer" | "events", payload: string): Promise<"ok" | "replay" | "unavailable"> {
  const v3 = Boolean(request.headers.get("x-vobiz-signature-v3"));
  const nonce = v3 ? request.headers.get("x-vobiz-signature-v3-nonce") : request.headers.get("x-vobiz-signature-v2-nonce");
  if (!nonce) return "ok"; // Direct edge-secret integration tests and internal calls have no provider nonce.
  if (nonce.length > 256) return "replay";
  const admin = createAdminClient();
  if (!admin) return "unavailable";
  const nonceHash = hash(`${v3 ? "v3" : "v2"}:${nonce}`);
  const payloadHash = hash(payload);
  const { error } = await admin.from("vobiz_webhook_receipts").insert({ endpoint, nonce_hash: nonceHash, payload_hash: payloadHash });
  if (!error) return "ok";
  if (error.code !== "23505") return "unavailable";
  const { data, error: lookupError } = await admin.from("vobiz_webhook_receipts").select("payload_hash")
    .eq("endpoint", endpoint).eq("nonce_hash", nonceHash).maybeSingle();
  if (lookupError || !data) return "unavailable";
  return data.payload_hash === payloadHash ? "ok" : "replay";
}
