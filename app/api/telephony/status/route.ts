import { NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";

export async function GET() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const ariConfigured = Boolean(
    (process.env.ASTERISK_ARI_URL?.trim() || process.env.ASTERISK_ARI_BASE_URL?.trim()) &&
    process.env.ASTERISK_ARI_USERNAME?.trim() &&
    process.env.ASTERISK_ARI_PASSWORD?.trim(),
  );
  const gatewayConfigured = Boolean(process.env.ASTERISK_SIP_ENDPOINT?.trim());
  let ariConnected = false;
  let gatewayRegistered = false;
  if (ariConfigured) {
    const baseUrl = (process.env.ASTERISK_ARI_URL || process.env.ASTERISK_ARI_BASE_URL || "").replace(/\/$/, "");
    const authorization = `Basic ${Buffer.from(`${process.env.ASTERISK_ARI_USERNAME}:${process.env.ASTERISK_ARI_PASSWORD}`).toString("base64")}`;
    try {
      const options = { headers: { Authorization: authorization }, cache: "no-store" as const, signal: AbortSignal.timeout(2500) };
      const info = await fetch(`${baseUrl}/ari/asterisk/info`, options);
      ariConnected = info.ok;
      if (ariConnected) {
        const endpoint = await fetch(`${baseUrl}/ari/endpoints/PJSIP/6001`, options);
        if (endpoint.ok) {
          const data = await endpoint.json() as { state?: string };
          gatewayRegistered = data.state === "online";
        }
      }
    } catch {
      ariConnected = false;
      gatewayRegistered = false;
    }
  }
  const audioInjectionVerified = process.env.AUDIO_INJECTION_VERIFIED === "true";
  const dialingEnabled = process.env.DIALING_ENABLED === "true";
  const reasons = [
    !ariConfigured && "Asterisk ARI credentials and URL are not configured.",
    ariConfigured && !ariConnected && "Asterisk ARI did not respond to an authenticated health check.",
    !gatewayConfigured && "The Android SIP gateway endpoint is not configured.",
    ariConnected && gatewayConfigured && !gatewayRegistered && "Android SIP endpoint 6001 is not registered with Asterisk.",
    !audioInjectionVerified && "Two-way cellular audio has not been verified on the phone.",
    !dialingEnabled && "Manual dialing is disabled by server configuration.",
    "The CRM has no verified call-control and live-media adapter yet.",
  ].filter((reason): reason is string => Boolean(reason));

  return NextResponse.json({
    state: "blocked",
    canStartCall: false,
    ariConfigured,
    ariConnected,
    gatewayConfigured,
    gatewayRegistered,
    audioInjectionVerified,
    dialingEnabled,
    reasons,
    message: "No call was placed. Enable dialing only after a consent-based test confirms AI audio at the receiver and receiver speech at the AI input.",
  });
}
