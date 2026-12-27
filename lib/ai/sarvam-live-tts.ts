import WebSocket from "ws";

type SarvamMessage = {
  type?: string;
  data?: { audio?: string; content_type?: string; event_type?: string; message?: string; code?: number };
};

export type SarvamLiveTtsOptions = {
  languageCode: string;
  speaker: string;
  model: "bulbul:v3" | "bulbul:v4-flash";
  onAudio: (audio: Buffer) => void;
  signal?: AbortSignal;
  url?: string;
};

export class SarvamLiveTtsSession {
  private finalTurn: { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout } | null = null;
  private closedError: Error | null = null;
  private audioHandler: (audio: Buffer) => void;
  private readonly socket: WebSocket;
  private signal?: AbortSignal;
  private readonly abortHandler = () => {
    this.fail(new Error("Sarvam TTS was cancelled."));
    this.socket.terminate();
  };

  private constructor(socket: WebSocket, onAudio: (audio: Buffer) => void, signal?: AbortSignal) {
    this.socket = socket;
    this.audioHandler = onAudio;
    this.setAbortSignal(signal);
    socket.on("message", (raw) => this.onMessage(raw.toString()));
    socket.on("error", (error) => this.fail(error instanceof Error ? error : new Error("Sarvam TTS socket error.")));
    socket.on("close", (code, reason) => {
      if (code !== 1000) this.fail(new Error(`Sarvam TTS socket closed (${code}): ${reason.toString()}`));
      else this.fail(new Error("Sarvam TTS socket closed after the utterance."));
    });
  }

  static async open(options: SarvamLiveTtsOptions) {
    if (options.signal?.aborted) throw new Error("Sarvam TTS was cancelled.");
    const key = process.env.SARVAM_API_KEY?.trim();
    if (!key) throw new Error("SARVAM_API_KEY is not configured.");
    const model = options.model;
    const url = options.url ?? `wss://api.sarvam.ai/text-to-speech/ws?model=${encodeURIComponent(model)}&send_completion_event=true`;
    const socket = new WebSocket(url, {
      headers: { "Api-Subscription-Key": key },
      handshakeTimeout: 10000,
      perMessageDeflate: false,
    });
    const abortConnecting = () => socket.terminate();
    options.signal?.addEventListener("abort", abortConnecting, { once: true });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Sarvam TTS WebSocket connection timed out.")), 10000);
      socket.once("open", () => { clearTimeout(timeout); resolve(); });
      socket.once("error", (error) => { clearTimeout(timeout); reject(error); });
      socket.once("unexpected-response", (_request, response) => {
        clearTimeout(timeout);
        reject(new Error(`Sarvam TTS WebSocket rejected the connection (HTTP ${response.statusCode ?? "unknown"}).`));
      });
    }).catch((error) => {
      socket.terminate();
      throw error;
    }).finally(() => options.signal?.removeEventListener("abort", abortConnecting));
    if (options.signal?.aborted) { socket.terminate(); throw new Error("Sarvam TTS was cancelled."); }
    const session = new SarvamLiveTtsSession(socket, options.onAudio, options.signal);
    socket.send(JSON.stringify({
      type: "config",
      data: {
        language_code: options.languageCode,
        speaker: options.speaker,
        output_audio_codec: "mulaw",
        speech_sample_rate: 8000,
        min_buffer_size: 30,
        max_chunk_length: 150,
      },
    }));
    return session;
  }

  get isOpen() { return this.socket.readyState === WebSocket.OPEN; }

  setAudioHandler(handler: (audio: Buffer) => void) { this.audioHandler = handler; }

  setAbortSignal(signal?: AbortSignal) {
    this.signal?.removeEventListener("abort", this.abortHandler);
    this.signal = signal;
    if (signal?.aborted) this.abortHandler();
    else signal?.addEventListener("abort", this.abortHandler, { once: true });
  }

  ping() {
    if (!this.isOpen) throw this.closedError ?? new Error("Sarvam TTS is not connected.");
    this.socket.send(JSON.stringify({ type: "ping" }));
  }

  sendText(text: string) {
    const value = text.trim();
    if (!value || !this.isOpen) throw this.closedError ?? new Error("Sarvam TTS is not connected.");
    if (value.length > 2500) throw new Error("Sarvam TTS text chunk exceeds 2,500 characters.");
    if (this.socket.bufferedAmount > 64 * 1024) throw new Error("Sarvam TTS text queue exceeded its limit.");
    this.socket.send(JSON.stringify({ type: "text", data: { text: value } }));
  }

  async flush() {
    if (!this.isOpen) throw this.closedError ?? new Error("Sarvam TTS is not connected.");
    if (this.finalTurn) throw new Error("Sarvam TTS already has a turn in progress.");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.finalTurn = null;
        reject(new Error("Sarvam TTS completion timed out."));
      }, 30000);
      this.finalTurn = {
        resolve: () => { clearTimeout(timer); this.finalTurn = null; resolve(); },
        reject: (error) => { clearTimeout(timer); this.finalTurn = null; reject(error); },
        timer,
      };
      this.socket.send(JSON.stringify({ type: "flush" }), (error) => {
        if (error && this.finalTurn) this.finalTurn.reject(error);
      });
    });
  }

  close() {
    this.setAbortSignal(undefined);
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) this.socket.close(1000, "Call turn complete");
  }

  private onMessage(raw: string) {
    let message: SarvamMessage;
    try { message = JSON.parse(raw) as SarvamMessage; }
    catch { this.fail(new Error("Sarvam TTS returned an invalid WebSocket message.")); return; }
    if (message.type === "audio" && message.data?.audio) {
      // Ignore provider frames after a flush completed. A late frame must not
      // bleed into the next turn when this call's socket is reused.
      if (!this.finalTurn) return;
      if (message.data.content_type && !message.data.content_type.toLowerCase().includes("mulaw")) {
        this.fail(new Error(`Sarvam TTS returned unsupported audio type: ${message.data.content_type}`));
        return;
      }
      this.audioHandler(Buffer.from(message.data.audio, "base64"));
    } else if (message.type === "event" && message.data?.event_type === "final") {
      this.finalTurn?.resolve();
    } else if (message.type === "error") {
      this.fail(new Error(message.data?.message ?? `Sarvam TTS returned an error (${message.data?.code ?? "unknown"}).`));
    }
  }

  private fail(error: Error) {
    this.closedError = error;
    if (this.finalTurn) this.finalTurn.reject(error);
  }
}
