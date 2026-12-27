import { performance } from "node:perf_hooks";

export type VoiceTrace = Record<string, number>;

/** Epoch-aligned monotonic milliseconds for correlating services on one VPS. */
export function voiceNowMs() { return performance.timeOrigin + performance.now(); }

export function voiceTraceDurations(trace: VoiceTrace) {
  const duration = (start: string, end: string) =>
    Number.isFinite(trace[start]) && Number.isFinite(trace[end]) ? Math.max(0, trace[end] - trace[start]) : null;
  return {
    endpointMs: duration("lastSpeechFrame", "endOfTurn"),
    edgeToSttMs: duration("endOfTurn", "sttRequest"),
    sttMs: duration("sttRequest", "sttComplete"),
    llmFirstTokenMs: duration("llmRequest", "llmFirstToken"),
    llmToTtsPhraseMs: duration("llmRequest", "firstTtsPhrase"),
    ttsPhraseToAudioMs: duration("firstTtsPhrase", "firstAudio"),
    audioToOutboundMs: duration("firstAudio", "firstOutboundFrame"),
    endToOutboundMs: duration("endOfTurn", "firstOutboundFrame"),
    bargeInClearMs: duration("interruptionDetected", "playbackCancellation"),
  };
}
