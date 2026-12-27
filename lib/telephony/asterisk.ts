/**
 * Demo-safe telephony boundary for the Asterisk/SIP gateway.
 * Keep credentials and media transport server-side. The UI should consume
 * normalized events from this adapter rather than talking to SIP directly.
 */
export type CallState = "idle" | "dialing" | "ringing" | "connected" | "ended";
export type AudioInjectionState = "unverified" | "verified" | "disabled";

export type AsteriskGatewayConfig = {
  ariBaseUrl: string;
  sipEndpoint: string;
  gatewayLabel: string;
  audioInjection: AudioInjectionState;
  demoMode: boolean;
};

export type TelephonyEvent =
  | { type: "state"; state: CallState }
  | { type: "transcript"; speaker: "agent" | "customer"; text: string }
  | { type: "audio-level"; level: number }
  | { type: "recording"; active: boolean };

export interface TelephonyAdapter {
  connect(): Promise<void>;
  dial(destination: string): Promise<void>;
  hangup(): Promise<void>;
  sendDtmf(digit: string): Promise<void>;
  onEvent(listener: (event: TelephonyEvent) => void): () => void;
}

export const asteriskGatewayConfig: AsteriskGatewayConfig = {
  ariBaseUrl: process.env.ASTERISK_ARI_BASE_URL ?? "",
  sipEndpoint: process.env.ASTERISK_SIP_ENDPOINT ?? "",
  gatewayLabel: "Android Jio SIM Gateway",
  audioInjection: "unverified",
  demoMode: true,
};

export const dialingSafety = {
  enabled: false,
  reason: "Android audio injection has not been verified",
  concurrency: 1,
};

/** Deliberately throws until the backend adapter and media path are verified. */
export function createAsteriskAdapter(): TelephonyAdapter {
  return {
    async connect() { throw new Error("Asterisk adapter is not enabled in demo mode."); },
    async dial() { throw new Error("Audio injection is unverified; demo mode remains enabled."); },
    async hangup() { return; },
    async sendDtmf() { return; },
    onEvent() { return () => undefined; },
  };
}
