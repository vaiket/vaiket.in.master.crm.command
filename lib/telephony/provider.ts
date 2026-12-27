/** Transport boundary for future SIP/Asterisk adapters. Provider state is stored in call_attempts. */
export type OutboundCall = {
  from: string;
  to: string;
  answerUrl: string;
  statusUrl: string;
  timeLimitSeconds: number;
  timeoutMs: number;
};
export type OutboundResult = { providerCallId: string | null; raw: Record<string, unknown> };
export interface TelephonyProvider {
  readonly id: string;
  startOutbound(input: OutboundCall): Promise<OutboundResult>;
  endCall(providerCallId: string): Promise<void>;
}
