import { SarvamLiveTtsSession } from "./sarvam-live-tts";

type Config = { callId: string; model: "bulbul:v3" | "bulbul:v4-flash"; languageCode: string; speaker: string; url?: string };
type Entry = { session: SarvamLiveTtsSession; voiceKey: string; busy: boolean; lastUsed: number };
const sessions = new Map<string, Entry>();
const opening = new Set<string>();
const MAX_CONNECTIONS = 16;
const IDLE_MS = 45_000;

function discard(callId: string, entry: Entry) {
  if (sessions.get(callId) === entry) sessions.delete(callId);
  entry.session.close();
}

const housekeeping = setInterval(() => {
  const now = Date.now();
  for (const [callId, entry] of sessions) {
    if (!entry.session.isOpen || (!entry.busy && now - entry.lastUsed > IDLE_MS)) { discard(callId, entry); continue; }
    try { entry.session.ping(); } catch { discard(callId, entry); }
  }
}, 25_000);
housekeeping.unref?.();

export async function acquireSarvamCall(config: Config, onAudio: (audio: Buffer) => void, signal: AbortSignal) {
  const voiceKey = `${config.model}:${config.languageCode}:${config.speaker}`;
  let entry = sessions.get(config.callId);
  if (entry?.busy || opening.has(config.callId)) throw new Error("Sarvam call session is already in use.");
  if (entry && (!entry.session.isOpen || entry.voiceKey !== voiceKey)) { discard(config.callId, entry); entry = undefined; }
  if (!entry) {
    if (sessions.size >= MAX_CONNECTIONS) {
      const idle = [...sessions.entries()].filter(([, value]) => !value.busy).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (idle) discard(idle[0], idle[1]);
    }
    if (sessions.size >= MAX_CONNECTIONS) throw new Error("Sarvam call connection limit reached.");
    opening.add(config.callId);
    try {
      const session = await SarvamLiveTtsSession.open({ model: config.model, languageCode: config.languageCode,
        speaker: config.speaker, onAudio, signal, url: config.url });
      entry = { session, voiceKey, busy: false, lastUsed: Date.now() };
      sessions.set(config.callId, entry);
    } finally { opening.delete(config.callId); }
  }
  const active = entry;
  active.busy = true;
  active.session.setAudioHandler(onAudio);
  active.session.setAbortSignal(signal);
  let released = false;
  let turnFinished = false;
  return {
    sendText(text: string) { active.session.sendText(text); },
    async flush() {
      try { await active.session.flush(); }
      finally { turnFinished = true; }
    },
    close() {
      if (released) return;
      released = true;
      active.session.setAbortSignal(undefined);
      // Provider audio has no turn identifier. Retire the socket after final
      // so delayed frames cannot reach the next turn's audio handler.
      if (turnFinished || signal.aborted || !active.session.isOpen) discard(config.callId, active);
      else { active.session.setAudioHandler(() => undefined); active.busy = false; active.lastUsed = Date.now(); }
    },
  };
}

export function closeSarvamCall(callId: string) {
  const entry = sessions.get(callId);
  if (entry) discard(callId, entry);
}
