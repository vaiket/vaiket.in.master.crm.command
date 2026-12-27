import type { TelephonyProvider } from "./provider";
import { vobizRequest } from "./vobiz";

export const vobizProvider: TelephonyProvider = {
  id: "vobiz",
  async startOutbound(input) {
    const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
    const raw = await vobizRequest(`/Account/${id}/Call/`, { method: "POST", body: JSON.stringify({
      from: input.from, to: input.to, answer_url: input.answerUrl, answer_method: "POST",
      hangup_url: input.statusUrl, hangup_method: "POST", time_limit: input.timeLimitSeconds,
    }) }, { timeoutMs: input.timeoutMs });
    return { raw, providerCallId: String(raw.request_uuid ?? raw.call_uuid ?? raw.CallUUID ?? "") || null };
  },
  async endCall(providerCallId) {
    const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
    await vobizRequest(`/Account/${id}/Call/${encodeURIComponent(providerCallId)}/`, { method: "DELETE" });
  },
};
