import WebSocket from "ws";
import { ProviderError } from "./provider-error";

const ttsError = (code: string, status = 503) => new ProviderError("sarvam", code, "Sarvam live TTS failed.", status);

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
    this.fail(ttsError("tts_cancelled", 499));
    this.socket.terminate();
  };

  private constructor(socket: WebSocket, onAudio: (audio: Buffer) => void, signal?: AbortSignal) {
    this.socket = socket;
    this.audioHandler = onAudio;
    this.setAbortSignal(signal);
    socket.on("message", (raw) => this.onMessage(raw.toString()));
    socket.on("error", () => this.fail(ttsError("ws_error")));
    socket.on("close", (code) => {
      if (code !== 1000) this.fail(ttsError(`ws_closed_${code}`));
      else this.fail(ttsError("ws_closed"));
    });
  }

  static async open(options: SarvamLiveTtsOptions) {
    if (options.signal?.aborted) throw ttsError("tts_cancelled", 499);
    const key = process.env.SARVAM_API_KEY?.trim();
    if (!key) throw ttsError("missing_credentials");
    const model = options.model;
    const url = options.url ?? `wss://api.sarvam.ai/text-to-speech/ws?model=${encodeURIComponent(model)}&send_completion_event=true`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url, {
        headers: { "Api-Subscription-Key": key },
        handshakeTimeout: 10000,
        perMessageDeflate: false,
      });
    } catch { throw ttsError("ws_initialization_error"); }
    const abortConnecting = () => socket.terminate();
    options.signal?.addEventListener("abort", abortConnecting, { once: true });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(ttsError("ws_connection_timeout", 504)), 10000);
      socket.once("open", () => { clearTimeout(timeout); resolve(); });
      socket.once("error", () => { clearTimeout(timeout); reject(ttsError("ws_connection_error")); });
      socket.once("unexpected-response", (_request, response) => {
        clearTimeout(timeout);
        reject(ttsError(`ws_http_${response.statusCode ?? "unknown"}`));
      });
    }).catch((error) => {
      socket.terminate();
      throw error;
    }).finally(() => options.signal?.removeEventListener("abort", abortConnecting));
    if (options.signal?.aborted) { socket.terminate(); throw ttsError("tts_cancelled", 499); }
    const session = new SarvamLiveTtsSession(socket, options.onAudio, options.signal);
    try { socket.send(JSON.stringify({
      type: "config",
      data: {
        language_code: options.languageCode,
        speaker: options.speaker,
        output_audio_codec: "mulaw",
        speech_sample_rate: 8000,
        min_buffer_size: 30,
        max_chunk_length: 150,
      },
    }), (error) => { if (error) { session.fail(ttsError("ws_send_failed")); socket.terminate(); } }); }
    catch { socket.terminate(); throw ttsError("ws_send_failed"); }
    return session;
  }

  get isOpen() { return this.socket.readyState === WebSocket.OPEN && !this.closedError; }

  setAudioHandler(handler: (audio: Buffer) => void) { this.audioHandler = handler; }

  setAbortSignal(signal?: AbortSignal) {
    this.signal?.removeEventListener("abort", this.abortHandler);
    this.signal = signal;
    if (signal?.aborted) this.abortHandler();
    else signal?.addEventListener("abort", this.abortHandler, { once: true });
  }

  ping() {
    if (this.closedError) throw this.closedError;
    if (!this.isOpen) throw this.closedError ?? ttsError("ws_disconnected");
    this.socket.send(JSON.stringify({ type: "ping" }));
  }

  sendText(text: string) {
    const value = text.trim();
    if (this.closedError) throw this.closedError;
    if (!value || !this.isOpen) throw this.closedError ?? ttsError("ws_disconnected");
    if (value.length > 2500) throw ttsError("invalid_text", 400);
    if (this.socket.bufferedAmount > 64 * 1024) throw ttsError("tts_text_queue_full");
    this.socket.send(JSON.stringify({ type: "text", data: { text: value } }));
  }

  async flush() {
    if (this.closedError) throw this.closedError;
    if (!this.isOpen) throw this.closedError ?? ttsError("ws_disconnected");
    if (this.finalTurn) throw ttsError("tts_turn_in_progress");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.finalTurn = null;
        reject(ttsError("tts_completion_timeout", 504));
      }, 30000);
      this.finalTurn = {
        resolve: () => { clearTimeout(timer); this.finalTurn = null; resolve(); },
        reject: (error) => { clearTimeout(timer); this.finalTurn = null; reject(error); },
        timer,
      };
      this.socket.send(JSON.stringify({ type: "flush" }), (error) => {
        if (error && this.finalTurn) this.finalTurn.reject(ttsError("ws_send_failed"));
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
    catch { this.fail(ttsError("invalid_ws_message")); return; }
    if (message.type === "audio" && message.data?.audio) {
      // Ignore provider frames after a flush completed. A late frame must not
      // bleed into the next turn when this call's socket is reused.
      if (!this.finalTurn) return;
      if (message.data.content_type && !message.data.content_type.toLowerCase().includes("mulaw")) {
        this.fail(ttsError("unsupported_audio_codec"));
        return;
      }
      this.audioHandler(Buffer.from(message.data.audio, "base64"));
    } else if (message.type === "event" && message.data?.event_type === "final") {
      this.finalTurn?.resolve();
    } else if (message.type === "error") {
      const code = message.data?.code;
      this.fail(ttsError(Number.isSafeInteger(code) && code! >= 0 ? `ws_provider_${code}` : "ws_provider_error"));
      this.socket.terminate();
    }
  }

  private fail(error: Error) {
    this.closedError ??= error;
    if (this.finalTurn) this.finalTurn.reject(this.closedError);
  }
}
