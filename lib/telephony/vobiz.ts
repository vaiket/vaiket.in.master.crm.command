const API = "https://api.vobiz.ai/api/v1";

export class VobizTransportError extends Error {
  constructor(public readonly kind: "timeout" | "network") {
    super(kind === "timeout" ? "Vobiz did not confirm the request before the timeout." : "The connection to Vobiz failed before a response was received.");
    this.name = "VobizTransportError";
  }
}

export class VobizHttpError extends Error {
  constructor(public readonly status: number) {
    super(`Vobiz returned HTTP ${status}.`);
    this.name = "VobizHttpError";
  }
}

export function vobizCredentials() {
  const authId = process.env.VOBIZ_AUTH_ID?.trim();
  const authToken = process.env.VOBIZ_AUTH_TOKEN?.trim();
  return authId && authToken ? { authId, authToken } : null;
}

export async function vobizRequest(path: string, init: RequestInit = {}, options: { timeoutMs?: number } = {}) {
  const credentials = vobizCredentials();
  if (!credentials) throw new Error("Vobiz API credentials are not configured.");
  const timeoutMs = Math.max(1000, Math.min(30000, options.timeoutMs ?? 5000));
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        "X-Auth-ID": credentials.authId,
        "X-Auth-Token": credentials.authToken,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new VobizTransportError(timedOut ? "timeout" : "network");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new VobizHttpError(response.status);
  return data as Record<string, unknown>;
}

export async function probeVobizAnswerEndpoint(url: string, timeoutMs = 4000) {
  try {
    const endpoint = new URL(url);
    if (endpoint.protocol !== "https:") return { ready: false, reason: "The Vobiz answer URL must use HTTPS." };
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "CallUUID=readiness-probe",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The edge rejects an unsigned webhook before it reaches the CRM.
    return response.status === 401
      ? { ready: true, reason: null }
      : { ready: false, reason: `The public Vobiz webhook returned HTTP ${response.status}; check the Cloudflare Tunnel.` };
  } catch {
    return { ready: false, reason: "The public Vobiz webhook could not be reached; check the Cloudflare Tunnel and DNS." };
  }
}

export function normalizeE164(value: string) {
  return value.replace(/[\s()-]/g, "");
}
