"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bot, Circle, Phone, PhoneOff, Radio, ShieldCheck } from "lucide-react";
import { Card } from "../../components/ui";

type Agent = { id: string; name: string; active: boolean };
type TranscriptLine = { id: string; speaker: string; text: string; createdAt: string };
type AudioDiagnostics = { reason?: string; tracks?: string[]; encoding?: string; sampleRate?: number; mediaFrames?: number; inboundFrames?: number; ignoredTrackFrames?: number; missingTrackFrames?: number; malformedFrames?: number; decodedBytes?: number; pcmuPayloadBytes?: number; pcmuSilenceBytes?: number; pcmuAllSilenceFrames?: number; sequenceGaps?: number; chunkGaps?: number; timestampGaps?: number; timestampBackwards?: number; firstMediaTimestampMs?: number | null; lastMediaTimestampMs?: number | null; meanRms?: number; maxRms?: number; lastThresholdRms?: number; noiseFloorRms?: number; framesAboveThreshold?: number; speechFrames?: number; speechDuringPlaybackFrames?: number; speechDuringProcessingFrames?: number; speechOnsets?: number; vadBaseRms?: number; vadMinSpeechMs?: number; vadEndSilenceMs?: number; currentSpeechMs?: number; currentSilenceMs?: number; dispatchedTurns?: number; noSpeechTurns?: number; successfulTurns?: number; playAudioChunks?: number; clearAudioCount?: number; checkpointCount?: number; stopCommands?: number; firstAudioByteMs?: number | null; lastStageLatency?: Record<string, number | null>; lastTurnStatus?: string; createdAt?: string };
type CallLifecycle = { hangup?: { CallStatus?: string; HangupCauseName?: string; HangupSource?: string; Duration?: string; BillDuration?: string; TotalCost?: string } | null; mediaClosed?: { closeCode?: number; closeReason?: string; stopCommands?: number; lastTurnStatus?: string } | null; streamStatus?: { Event?: string; CallUUID?: string; [key: string]: unknown } | null };
type CallCosts = { groqUsd: number; sarvamInr: number; turns: number };
type Readiness = {
  provider?: string;
  state: string;
  canStartCall: boolean;
  testNumberCanStartCall?: boolean;
  testNumberReasons?: string[];
  testNumberMessage?: string;
  configured?: boolean;
  accountReachable?: boolean;
  balance?: unknown;
  numberCount?: number;
  callerIdAssigned?: boolean;
  outboundEligible?: boolean;
  callerId?: string;
  inboundEligible?: boolean;
  outboundConfigured?: boolean;
  statusConfigured?: boolean;
  mediaConfigured?: boolean;
  publicWebhookReady?: boolean;
  activeCallCount?: number;
  dialingEnabled: boolean;
  reasons: string[];
  message: string;
};

export default function LiveCallingPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState("");
  const [phone, setPhone] = useState("");
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [callId, setCallId] = useState("");
  const [callState, setCallState] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [audioDiagnostics, setAudioDiagnostics] = useState<AudioDiagnostics | null>(null);
  const [callLifecycle, setCallLifecycle] = useState<CallLifecycle | null>(null);
  const [recordingConsent, setRecordingConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const startInFlight = useRef(false);
  const startRequestId = useRef<string | null>(null);
  const [startUnconfirmed, setStartUnconfirmed] = useState(false);
  const [startPhase, setStartPhase] = useState("");
  const [durationSeconds, setDurationSeconds] = useState(14400);
  const [silenceTimeoutSeconds, setSilenceTimeoutSeconds] = useState(0);
  const [aiRetryAttempts, setAiRetryAttempts] = useState(1);
  const [costs, setCosts] = useState<CallCosts | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([
      fetch("/api/ai-agents").then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Could not load AI agents.");
        return (data.agents || []) as Agent[];
      }),
      fetch("/api/telephony/vobiz/status").then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Could not load call readiness.");
        return data as Readiness;
      }),
    ]).then(([loadedAgents, state]) => {
      if (!live) return;
      setAgents(loadedAgents.filter((item) => item.active));
      setAgentId(loadedAgents.find((item) => item.active)?.id || "");
      setReadiness(state);
    }).catch((caught: unknown) => {
      if (live) setError(caught instanceof Error ? caught.message : "Could not load calling setup.");
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!conversationId) return;
    let live = true;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/telephony/vobiz/transcript?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" });
        const data = await response.json();
        if (live && response.ok) {
          setTranscript(data.events ?? []);
          setAudioDiagnostics(data.diagnostics ?? null);
          setCallLifecycle(data.lifecycle ?? null);
          if (data.costs) setCosts(data.costs as CallCosts);
          if (data.state) {
            const state = String(data.state);
            setCallState(state);
            if (["completed", "hangup", "failed", "busy", "no-answer", "noanswer", "canceled", "cancelled", "rejected"].includes(state.toLowerCase().replace(/[\s_]+/g, "-"))) { setCallId(""); startRequestId.current = null; }
          }
        }
      } catch { /* keep the last visible transcript while the network retries */ }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => { live = false; window.clearInterval(timer); };
  }, [conversationId]);

  const normalizedPhone = phone.replace(/[\s()-]/g, "");
  const validPhone = /^\+[1-9]\d{7,14}$/.test(normalizedPhone);
  const testNumberSelected = normalizedPhone === "+917992458570";
  const selectedReady = testNumberSelected ? readiness?.testNumberCanStartCall : readiness?.canStartCall;
  const selectedReasons = testNumberSelected ? readiness?.testNumberReasons : readiness?.reasons;
  const selectedMessage = testNumberSelected ? readiness?.testNumberMessage : readiness?.message;
  const canStart = Boolean(selectedReady && agentId && validPhone && consentConfirmed && !callId && !busy && !startUnconfirmed);

  async function startCall() {
    if (startInFlight.current || !canStart) return;
    startInFlight.current = true;
    setBusy(true); setError(""); setStartPhase("Checking consent, existing calls and webhook connectivity…");
    let responseReceived = false;
    try {
      setCosts(null);
      startRequestId.current ??= crypto.randomUUID();
      const response = await fetch("/api/telephony/vobiz/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: startRequestId.current, to: normalizedPhone, agentId, consentConfirmed, recordingConsent, durationSeconds, silenceTimeoutSeconds, aiRetryAttempts }) });
      responseReceived = true;
      setStartPhase("Reading Vobiz confirmation…");
      const data = await response.json().catch(() => ({}));
      if (data.uncertain) {
        setStartUnconfirmed(true);
        setCallState("Call start unconfirmed");
        if (data.conversationId) setConversationId(String(data.conversationId));
        throw new Error(data.error || "Vobiz may have started the call. Check Call History before trying again.");
      }
      if (!response.ok) throw new Error(data.error || `Call request failed (HTTP ${response.status}).`);
      if (data.duplicate) {
        if (data.providerCallId) { setCallId(String(data.providerCallId)); setConversationId(String(data.conversationId || "")); setCallState("Call already requested"); return; }
        setStartUnconfirmed(true);
        throw new Error(data.message || "The prior request is still being reconciled. Do not redial.");
      }
      const startedId = data.call?.request_uuid || data.call?.call_uuid || data.call?.CallUUID;
      if (!startedId) {
        setStartUnconfirmed(true);
        throw new Error("Vobiz accepted the request without a call ID. Check Call History before trying again.");
      }
      setCallId(String(startedId)); setCallState("Call requested");
      setConversationId(String(data.conversationId || ""));
      if (data.trackingWarning) setError(String(data.trackingWarning));
    } catch (caught) {
      if (!responseReceived) {
        setStartUnconfirmed(true);
        setCallState("Call start unconfirmed");
        setError("The CRM connection ended before call confirmation. Check Call History and Vobiz before trying again.");
      } else setError(caught instanceof Error ? caught.message : "Could not start the call.");
    } finally { startInFlight.current = false; setBusy(false); setStartPhase(""); }
  }

  async function recheckCallReadiness() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/telephony/vobiz/status", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not recheck call readiness.");
      setReadiness(data as Readiness);
      if ((testNumberSelected ? data.testNumberCanStartCall : data.canStartCall) && data.activeCallCount === 0) {
        setStartUnconfirmed(false);
        setCallState("Ready for a manual call");
      } else setError(((testNumberSelected ? data.testNumberReasons : data.reasons) || []).join(" ") || "The previous call attempt has not been resolved.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not recheck call readiness."); }
    finally { setBusy(false); }
  }

  async function endCall() {
    if (!callId) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/telephony/vobiz/calls?callId=${encodeURIComponent(callId)}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not end the Vobiz call.");
      setCallId(""); startRequestId.current = null; setCallState("Call ended");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not end the call."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-paper px-4 py-6 text-ink sm:px-7 lg:px-10">
    <div className="mx-auto max-w-5xl">
      <header className="mb-6">
        <p className="text-xs text-muted">Workspace / Live calling</p>
        <h1 className="mt-2 text-2xl font-semibold">AI call test</h1>
        <p className="mt-1 text-sm text-muted">One manually started, consent-based call through Vobiz.</p>
      </header>

      {error && <div role="alert" className="mb-4 rounded-lg border border-rose-400/30 bg-rose-400/10 p-3 text-sm text-danger">{error}</div>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="border-line bg-panel p-5">
          <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold"><Phone size={16} className="text-accent" />Call controls</h2>
          <label className="mb-4 block text-xs font-medium text-muted">Phone number
            <input inputMode="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+91…" aria-describedby="phone-help" className="input mt-1.5" />
            <span id="phone-help" className="mt-1 block text-[11px]">Enter one E.164 number with + for a consent-based call.</span>
          </label>
          <label className="mb-5 block text-xs font-medium text-muted">AI agent
            <select value={agentId} onChange={(event) => setAgentId(event.target.value)} disabled={loading} className="input mt-1.5">
              <option value="">{loading ? "Loading agents…" : "Select an active agent"}</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
          </label>
          <div className="mb-5 grid gap-3 sm:grid-cols-3">
            <label className="block text-xs font-medium text-muted">Call duration limit (seconds)
              <input type="number" min={30} max={14400} step={30} value={durationSeconds} onChange={(event) => setDurationSeconds(Math.max(30, Math.min(14400, Number(event.target.value) || 14400)))} className="input mt-1.5" />
            </label>
            <label className="block text-xs font-medium text-muted">End after caller silence (seconds)
              <input type="number" min={0} max={900} step={5} value={silenceTimeoutSeconds} onChange={(event) => setSilenceTimeoutSeconds(Math.max(0, Math.min(900, Number(event.target.value) || 0)))} className="input mt-1.5" />
              <span className="mt-1 block text-[11px]">Set to 0 to let the call continue until a participant hangs up.</span>
            </label>
            <label className="block text-xs font-medium text-muted">AI retry policy
              <select value={aiRetryAttempts} onChange={(event) => setAiRetryAttempts(Number(event.target.value))} className="input mt-1.5">
                <option value={1}>No retry</option>
                <option value={2}>Retry one transient AI error</option>
              </select>
              <span className="mt-1 block text-[11px]">A retry never redials the customer.</span>
            </label>
          </div>
          <label className="mb-4 flex items-start gap-2 text-xs text-muted"><input type="checkbox" checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} className="mt-0.5 accent-emerald-400" />I confirm the recipient has agreed to receive this AI test call.</label>
          <label className="mb-4 flex items-start gap-2 text-xs text-muted"><input type="checkbox" checked={recordingConsent} onChange={(event) => setRecordingConsent(event.target.checked)} className="mt-0.5 accent-emerald-400" />The recipient has also agreed to call recording. Recording is stored in Tigris.</label>
          <div className="sticky top-2 z-10 -mx-2 flex flex-wrap gap-2 rounded-lg border border-line bg-panel/95 px-2 py-2 backdrop-blur">
            <button type="button" disabled={!canStart} onClick={() => void startCall()} title={selectedReasons?.join(" ") || "Call path is not ready."} className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-4 text-sm font-semibold text-onaccent disabled:cursor-not-allowed disabled:opacity-45"><Phone size={15} />{startPhase ? "Starting call…" : "Start Call"}</button>
            <button type="button" disabled={!callId || busy} onClick={() => void endCall()} className="inline-flex h-10 items-center gap-2 rounded-md border border-line bg-paper px-4 text-sm font-medium text-ink disabled:cursor-not-allowed disabled:opacity-45"><PhoneOff size={15} />End Call</button>
            {startUnconfirmed && !callId && <button type="button" disabled={busy} onClick={() => void recheckCallReadiness()} className="inline-flex h-10 items-center rounded-md border border-line bg-paper px-4 text-sm font-medium text-ink disabled:opacity-45">Recheck call status</button>}
          </div>
          <p role="status" className="mt-3 text-xs text-muted">{startPhase || selectedMessage || (loading ? "Checking call path…" : "Call path status unavailable.")}</p>

          <section className="mt-6 border-t border-line pt-4" aria-label="Live transcript">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-medium">Live transcript</h3><span className="inline-flex items-center gap-1.5 text-[11px] text-muted"><Circle size={7} />{callState || "Not connected"}</span></div>
            <div aria-live="polite" className="min-h-36 space-y-2 rounded-lg border border-line bg-paper p-3 text-xs">{transcript.length ? transcript.map((line) => <p key={line.id}><span className="mr-2 font-semibold capitalize text-accent">{line.speaker}</span>{line.text}</p>) : <p className="grid min-h-28 place-items-center text-center text-muted">{callId ? "Waiting for the first spoken turn…" : "Transcript will appear here after a call begins."}</p>}</div>
          </section>
          <section className="mt-5 border-t border-line pt-4" aria-label="Live audio diagnostics">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-medium">Live audio diagnostics</h3><span className="text-[10px] text-muted">{audioDiagnostics?.createdAt ? new Date(audioDiagnostics.createdAt).toLocaleTimeString() : "Waiting for stream"}</span></div>
            {audioDiagnostics && (audioDiagnostics.inboundFrames ?? 0) >= 500 && (audioDiagnostics.playAudioChunks ?? 0) > 0 && (audioDiagnostics.maxRms ?? 0) < 30 && (audioDiagnostics.speechFrames ?? 0) === 0 && (
              <p role="alert" className="mb-3 rounded-lg border border-amber-400/50 bg-amber-400/10 p-3 text-xs text-warning">No caller audio is reaching the AI. Vobiz is sending inbound frames, but they contain near-silence. Check the recipient phone microphone, mute setting, and carrier audio path. STT and AI replies cannot start until speech reaches this stream.</p>
            )}
            {audioDiagnostics ? <div className="font-diagnostic grid grid-cols-2 gap-2 rounded-lg border border-line bg-paper p-3 text-[11px] sm:grid-cols-3">
              <Diagnostic label="Inbound track" value={`${audioDiagnostics.tracks?.join(", ") || "unknown"} · ${audioDiagnostics.encoding || "unknown"} / ${audioDiagnostics.sampleRate || "?"} Hz`} />
              <Diagnostic label="Frames received / inbound" value={`${audioDiagnostics.mediaFrames ?? 0} / ${audioDiagnostics.inboundFrames ?? 0}`} />
              <Diagnostic label="Decoded bytes" value={String(audioDiagnostics.decodedBytes ?? 0)} />
              <Diagnostic label="Raw PCMU silence bytes" value={audioDiagnostics.pcmuPayloadBytes ? `${audioDiagnostics.pcmuSilenceBytes ?? 0} / ${audioDiagnostics.pcmuPayloadBytes} (${Math.round(100 * (audioDiagnostics.pcmuSilenceBytes ?? 0) / audioDiagnostics.pcmuPayloadBytes)}%)` : "Awaiting PCMU frames"} />
              <Diagnostic label="All-silence PCMU frames" value={String(audioDiagnostics.pcmuAllSilenceFrames ?? 0)} />
              <Diagnostic label="RMS mean / peak" value={`${audioDiagnostics.meanRms ?? 0} / ${audioDiagnostics.maxRms ?? 0}`} />
              <Diagnostic label="Voice frames / onsets" value={`${audioDiagnostics.speechFrames ?? 0} / ${audioDiagnostics.speechOnsets ?? 0}`} />
              <Diagnostic label="Voice during playback" value={String(audioDiagnostics.speechDuringPlaybackFrames ?? 0)} />
              <Diagnostic label="VAD base / current / noise floor" value={`${audioDiagnostics.vadBaseRms ?? 0} / ${audioDiagnostics.lastThresholdRms ?? 0} / ${audioDiagnostics.noiseFloorRms ?? 0} RMS`} />
              <Diagnostic label="VAD speech minimum / end silence" value={`${audioDiagnostics.vadMinSpeechMs ?? 0} ms / ${audioDiagnostics.vadEndSilenceMs ?? 0} ms`} />
              <Diagnostic label="Turns / no speech" value={`${audioDiagnostics.dispatchedTurns ?? 0} / ${audioDiagnostics.noSpeechTurns ?? 0}`} />
              <Diagnostic label="Caller speech to STT" value={(audioDiagnostics.dispatchedTurns ?? 0) > 0 ? audioDiagnostics.lastStageLatency?.sttMs != null ? `STT completed in ${audioDiagnostics.lastStageLatency.sttMs} ms` : audioDiagnostics.lastTurnStatus || "Turn sent to STT" : (audioDiagnostics.speechFrames ?? 0) > 0 ? "Speech detected; collecting the turn" : "No caller speech detected"} />
              <Diagnostic label="Sequence / chunk / time gaps" value={`${audioDiagnostics.sequenceGaps ?? 0} / ${audioDiagnostics.chunkGaps ?? 0} / ${audioDiagnostics.timestampGaps ?? 0}`} />
              <Diagnostic label="Media clock first / last" value={`${audioDiagnostics.firstMediaTimestampMs ?? "—"} / ${audioDiagnostics.lastMediaTimestampMs ?? "—"} ms`} />
              <Diagnostic label="Track anomalies / malformed frames" value={`${audioDiagnostics.ignoredTrackFrames ?? 0} / ${audioDiagnostics.malformedFrames ?? 0}`} />
              <Diagnostic label="Playback chunks / clears" value={`${audioDiagnostics.playAudioChunks ?? 0} / ${audioDiagnostics.clearAudioCount ?? 0}`} />
              <Diagnostic label="First audio byte" value={audioDiagnostics.firstAudioByteMs == null ? "—" : `${audioDiagnostics.firstAudioByteMs} ms`} />
              <Diagnostic label="STT / LLM / TTS" value={audioDiagnostics.lastStageLatency ? `${audioDiagnostics.lastStageLatency.sttMs ?? "—"} / ${audioDiagnostics.lastStageLatency.llmMs ?? "—"} / ${audioDiagnostics.lastStageLatency.ttsMs ?? "—"} ms` : "—"} />
              <Diagnostic label="Last turn / close reason" value={`${audioDiagnostics.lastTurnStatus || "—"} · ${audioDiagnostics.reason || "live"}`} />
              {callLifecycle?.hangup && <Diagnostic label="Vobiz hangup" value={`${callLifecycle.hangup.HangupCauseName || callLifecycle.hangup.CallStatus || "reported"} · ${callLifecycle.hangup.HangupSource || "unknown source"} · ${callLifecycle.hangup.TotalCost || "cost pending"}`} />}
              {callLifecycle?.mediaClosed && <Diagnostic label="WebSocket close / stop sent" value={`${callLifecycle.mediaClosed.closeCode ?? "?"} ${callLifecycle.mediaClosed.closeReason || ""} / ${callLifecycle.mediaClosed.stopCommands ?? 0}`} />}
              {callLifecycle?.streamStatus && <Diagnostic label="Vobiz stream status" value={String(callLifecycle.streamStatus.Event || "reported")} />}
            </div> : <p className="rounded-lg border border-line bg-paper p-4 text-xs text-muted">Frame counts, inbound track, energy, VAD decisions, and turn dispatch appear when the media stream starts.</p>}
            <p className="mt-2 text-[11px] text-muted">For a manual diagnostic call, ask the consenting recipient to say a short phrase after the greeting, then compare raw PCMU silence bytes, RMS, speech frames, dispatched turns, and STT status here. If frames arrive but energy stays near zero, capture the call ID for Vobiz support.</p>
          </section>
          <section className="mt-5 border-t border-line pt-4" aria-label="Per-call AI cost">
            <h3 className="mb-2 text-sm font-medium">Per-call AI cost</h3>
            <p className="text-xs text-muted">{costs ? `${costs.turns} turn(s) · Groq $${costs.groqUsd.toFixed(6)} · Sarvam ₹${costs.sarvamInr.toFixed(4)}` : "Provider usage appears here after AI turns complete."}</p>
          </section>
        </Card>

        <Card className="h-fit border-line bg-panel p-5">
          <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16} className="text-accent" />Call readiness</h2>
          <div className="space-y-3 text-xs">
            <ReadinessRow label="Vobiz credentials" ready={readiness?.configured} />
            <ReadinessRow label="Vobiz account API" ready={readiness?.accountReachable} />
            <ReadinessRow label="Caller ID assigned" ready={readiness?.callerIdAssigned} />
            <ReadinessRow label="Outbound voice and balance" ready={readiness?.outboundEligible} />
            <ReadinessRow label="Inbound routing" ready={readiness?.inboundEligible} />
            <ReadinessRow label="Secure callback and media URLs" ready={readiness?.outboundConfigured && readiness?.statusConfigured && readiness?.mediaConfigured} />
            <ReadinessRow label="Public webhook tunnel" ready={readiness?.publicWebhookReady} />
            <ReadinessRow label="Available call slot" ready={typeof readiness?.activeCallCount === "number" ? readiness.activeCallCount === 0 : undefined} />
            <ReadinessRow label="Manual dialing enabled" ready={readiness?.dialingEnabled} />
          </div>
          {!!selectedReasons?.length && <div className="mt-4 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3">
            <p className="flex items-center gap-2 text-xs font-medium text-warning"><AlertTriangle size={14} />Calling is blocked</p>
            <ul className="mt-2 list-inside list-disc space-y-1 text-[11px] leading-5 text-warning">{selectedReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
          </div>}
          <p className="mt-4 flex items-start gap-2 text-[11px] leading-5 text-muted"><Radio size={14} className="mt-0.5 shrink-0" />Success requires the receiver to hear generated speech and the AI pipeline to transcribe the receiver’s speech. Registration or RTP counters alone do not clear this gate.</p>
          <p className="mt-4 flex items-center gap-2 text-[11px] text-muted"><Bot size={13} />Only one call can be started manually.</p>
          {readiness?.callerId && <p className="mt-2 text-[11px] text-muted">Caller ID: {readiness.callerId} · {readiness.numberCount ?? 0} assigned number(s)</p>}
          {readiness?.balance !== null && readiness?.balance !== undefined && <p className="mt-2 break-all text-[11px] text-muted">Account balance: {JSON.stringify(readiness.balance)}</p>}
        </Card>
      </div>
    </div>
  </main>;
}

function Diagnostic({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><p className="text-muted">{label}</p><p className="mt-1 break-words font-medium text-ink">{value}</p></div>;
}

function ReadinessRow({ label, ready }: { label: string; ready?: boolean }) {
  return <div className="flex items-center justify-between gap-3"><span className="text-muted">{label}</span><span className={ready === true ? "text-success" : "text-warning"}>{ready === undefined ? "Unavailable" : ready ? "Ready" : "Blocked"}</span></div>;
}
