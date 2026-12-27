import { createHmac, timingSafeEqual } from "node:crypto";

const fields = ["agentId", "conversationId", "direction", "recordingConsent", "silenceTimeoutSeconds", "aiRetryAttempts"] as const;
function secret() { return process.env.VOBIZ_CALLBACK_CONTEXT_SECRET || process.env.VOBIZ_MEDIA_SECRET || process.env.VOBIZ_AUTH_TOKEN || ""; }
function digest(url: URL, key: string) {
  const claims = fields.map((field) => `${field}=${url.searchParams.get(field) ?? ""}`).join("&") + `&ctxExpires=${url.searchParams.get("ctxExpires") ?? ""}`;
  return createHmac("sha256", key).update(claims).digest("hex");
}
export function signCallbackContext(url: URL) {
  const key = secret();
  if (!key) throw new Error("Vobiz callback context secret is unavailable.");
  url.searchParams.set("ctxExpires", String(Date.now() + 2 * 60 * 60 * 1000));
  url.searchParams.set("ctxSig", digest(url, key));
  return url;
}
export function validCallbackContext(url: URL) {
  const key = secret();
  const expires = Number(url.searchParams.get("ctxExpires"));
  const signature = url.searchParams.get("ctxSig") ?? "";
  if (!key || !Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + 2 * 60 * 60 * 1000 || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const actual = Buffer.from(signature, "hex");
  const expected = Buffer.from(digest(url, key), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
