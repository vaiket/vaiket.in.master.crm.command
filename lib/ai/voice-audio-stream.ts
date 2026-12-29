import { performance } from "node:perf_hooks";
import { VoicePhrases } from "./voice-phrases";
import { ProviderError } from "./provider-error";

type TtsSession = { sendText(text: string): void; flush(): Promise<void>; close(): void };
const AUDIO_QUEUE_LIMIT_BYTES = 256 * 1024;
const AUDIO_CHUNK_LIMIT_BYTES = 64 * 1024;
const queueMetrics = { activeStreams: 0, textPhrases: 0, textCharacters: 0, audioBytes: 0,
  peakTextPhrases: 0, peakTextCharacters: 0, peakAudioBytes: 0,
  producedAudioBytes: 0, deliveredAudioBytes: 0, sentTtsPhrases: 0, failedStreams: 0 };

export function voiceAudioQueueSnapshot() { return { ...queueMetrics }; }

/** Streams completed LLM phrases through one TTS connection with bounded producer queues. */
export async function createVoiceAudioStream<T>(options: {
  openTts: (onAudio: (audio: Buffer) => void, signal: AbortSignal) => Promise<TtsSession>;
  runLlm: (onDelta: (delta: string) => void, signal: AbortSignal) => Promise<T>;
  onLlmComplete?: (answer: T) => Promise<void>;
  onLlmPartial?: (text: string) => Promise<void>;
  signal?: AbortSignal;
  onTrace?: (stage: "first_tts_phrase" | "first_audio", elapsedMs: number) => void;
  onFailure?: (error: unknown, stage: "llm" | "tts" | "stream") => void;
}) {
  const started = performance.now();
  const aborter = new AbortController();
  const abortFromCaller = () => aborter.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (options.signal?.aborted) aborter.abort();
  const phrases = new VoicePhrases(100, 3000);
  let generatedText = "";
  const textQueue: string[] = [];
  let textQueueChars = 0;
  let finishedText = false;
  let sourceFinished = false;
  let streamClosed = false;
  let firstAudioSeen = false;
  let firstTtsPhraseSeen = false;
  let textMetricsReleased = false;
  let streamMetricsReleased = false;
  let sessionReleased = false;
  const audioQueue: Uint8Array[] = [];
  let audioQueueBytes = 0;
  const wakeTextWorker: { current: (() => void) | null } = { current: null };
  const wakeStreamReader: { current: (() => void) | null } = { current: null };
  let session: TtsSession | null = null;
  const closeSession = () => {
    if (!session || sessionReleased) return;
    sessionReleased = true;
    try { session.close(); } catch { /* provider teardown is best effort after cancellation */ }
  };
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let resolveFirstAudio!: () => void;
  let rejectFirstAudio!: (error: Error) => void;
  const firstAudio = new Promise<void>((resolve, reject) => { resolveFirstAudio = resolve; rejectFirstAudio = reject; });
  void firstAudio.catch(() => undefined);

  const releaseQueues = (force = false) => {
    if (!textMetricsReleased && (force || sourceFinished || streamClosed)) {
      textMetricsReleased = true;
      queueMetrics.textPhrases = Math.max(0, queueMetrics.textPhrases - textQueue.length);
      queueMetrics.textCharacters = Math.max(0, queueMetrics.textCharacters - textQueueChars);
      textQueue.length = 0;
      textQueueChars = 0;
    }
    if (force) {
      queueMetrics.audioBytes = Math.max(0, queueMetrics.audioBytes - audioQueueBytes);
      audioQueue.length = 0;
      audioQueueBytes = 0;
    }
    if (!streamMetricsReleased && (force || (streamClosed && sourceFinished && audioQueueBytes === 0))) {
      streamMetricsReleased = true;
      queueMetrics.activeStreams = Math.max(0, queueMetrics.activeStreams - 1);
    }
  };

  const closeIfDrained = () => {
    if (sourceFinished && audioQueueBytes === 0 && !streamClosed) {
      streamClosed = true;
      try { controller.close(); } catch { /* stream was already cancelled */ }
      releaseQueues();
    }
  };

  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    async pull(value) {
      while (!streamClosed) {
        const chunk = audioQueue.shift();
        if (chunk) {
          audioQueueBytes -= chunk.byteLength;
          queueMetrics.audioBytes = Math.max(0, queueMetrics.audioBytes - chunk.byteLength);
          queueMetrics.deliveredAudioBytes += chunk.byteLength;
          value.enqueue(chunk);
          closeIfDrained();
          return;
        }
        if (sourceFinished) { closeIfDrained(); return; }
        await new Promise<void>(resolve => { wakeStreamReader.current = resolve; });
        wakeStreamReader.current = null;
      }
    },
    cancel() {
      streamClosed = true;
      aborter.abort();
      wakeStreamReader.current?.();
      wakeTextWorker.current?.();
      releaseQueues(true);
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));

  queueMetrics.activeStreams++;
  const fail = (error: unknown, stage: "llm" | "tts" | "stream" = "stream") => {
    if (streamClosed) return;
    queueMetrics.failedStreams++;
    options.onFailure?.(error, stage);
    const failure = error instanceof Error ? error : new Error("Voice stream failed.");
    streamClosed = true;
    sourceFinished = true;
    if (!firstAudioSeen) rejectFirstAudio(failure);
    try { controller.error(failure); } catch { /* stream was already closed */ }
    aborter.abort();
    closeSession();
    wakeStreamReader.current?.();
    wakeTextWorker.current?.();
    releaseQueues(true);
  };

  aborter.signal.addEventListener("abort", () => {
    if (!streamClosed) {
      streamClosed = true;
      sourceFinished = true;
      if (!firstAudioSeen) rejectFirstAudio(new Error("Voice stream was cancelled."));
      try { controller.error(new Error("Voice stream was cancelled.")); } catch { /* stream already closed */ }
    }
    closeSession();
    wakeStreamReader.current?.();
    wakeTextWorker.current?.();
    releaseQueues(true);
  }, { once: true });

  const pushAudio = (audio: Buffer) => {
    if (streamClosed || aborter.signal.aborted || !audio.length) return;
    if (audio.length > AUDIO_CHUNK_LIMIT_BYTES || audioQueueBytes + audio.length > AUDIO_QUEUE_LIMIT_BYTES) {
      fail(new ProviderError("sarvam", "tts_audio_queue_limit", "Voice audio queue exceeded its limit.", 503), "tts");
      return;
    }
    const chunk = new Uint8Array(audio);
    audioQueue.push(chunk);
    audioQueueBytes += chunk.byteLength;
    queueMetrics.audioBytes += chunk.byteLength;
    queueMetrics.producedAudioBytes += chunk.byteLength;
    queueMetrics.peakAudioBytes = Math.max(queueMetrics.peakAudioBytes, audioQueueBytes);
    if (!firstAudioSeen) {
      firstAudioSeen = true;
      options.onTrace?.("first_audio", performance.now() - started);
      resolveFirstAudio();
    }
    wakeStreamReader.current?.();
  };

  const enqueueText = (phrase: string) => {
    if (!phrase || aborter.signal.aborted) return;
    textQueue.push(phrase);
    textQueueChars += phrase.length;
    queueMetrics.textPhrases++;
    queueMetrics.textCharacters += phrase.length;
    queueMetrics.peakTextPhrases = Math.max(queueMetrics.peakTextPhrases, queueMetrics.textPhrases);
    queueMetrics.peakTextCharacters = Math.max(queueMetrics.peakTextCharacters, queueMetrics.textCharacters);
    if (textQueue.length > 8 || textQueueChars > 1200) throw new Error("Voice text queue exceeded its limit.");
    wakeTextWorker.current?.();
  };

  const takeText = async (): Promise<string | null> => {
    while (!textQueue.length && !finishedText && !aborter.signal.aborted) await new Promise<void>(resolve => { wakeTextWorker.current = resolve; });
    wakeTextWorker.current = null;
    const phrase = textQueue.shift();
    if (phrase) {
      textQueueChars -= phrase.length;
      queueMetrics.textPhrases = Math.max(0, queueMetrics.textPhrases - 1);
      queueMetrics.textCharacters = Math.max(0, queueMetrics.textCharacters - phrase.length);
      return phrase;
    }
    return null;
  };

  const runWorker = async () => {
    while (true) {
      const phrase = await takeText();
      if (phrase === null) return;
      if (!firstTtsPhraseSeen) {
        firstTtsPhraseSeen = true;
        options.onTrace?.("first_tts_phrase", performance.now() - started);
      }
      session!.sendText(phrase);
      queueMetrics.sentTtsPhrases++;
      await session!.flush();
    }
  };

  let llmTask: Promise<T>;
  try {
    llmTask = options.runLlm(delta => {
      generatedText += delta;
      for (const phrase of phrases.push(delta)) enqueueText(phrase);
    }, aborter.signal).then(async answer => {
      await options.onLlmComplete?.(answer);
      for (const phrase of phrases.finish()) enqueueText(phrase);
      finishedText = true;
      wakeTextWorker.current?.();
      return answer;
    }).catch(async error => {
      if (!aborter.signal.aborted && generatedText.trim()) await options.onLlmPartial?.(generatedText.trim()).catch(() => undefined);
      fail(error, "llm");
      throw error;
    });
    void llmTask.catch(() => undefined);
  } catch (error) {
    options.signal?.removeEventListener("abort", abortFromCaller);
    fail(error);
    throw error;
  }

  let worker: Promise<void>;
  try {
    session = await options.openTts(pushAudio, aborter.signal);
    if (aborter.signal.aborted) throw new Error("Voice stream was cancelled.");
    worker = runWorker();
    void worker.catch(error => fail(error, "tts"));
  } catch (error) {
    fail(error, "tts");
    closeSession();
    options.signal?.removeEventListener("abort", abortFromCaller);
    throw error;
  }

  const completion = (async () => {
    try {
      const answer = await llmTask;
      await worker;
      if (!firstAudioSeen) throw new ProviderError("sarvam", "tts_empty_audio", "Voice synthesis produced no audio.", 503);
      sourceFinished = true;
      closeIfDrained();
      wakeStreamReader.current?.();
      return answer;
    } catch (error) { fail(error, error instanceof ProviderError && error.provider === "sarvam" ? "tts" : "stream"); throw error; }
    finally {
      closeSession();
      options.signal?.removeEventListener("abort", abortFromCaller);
      releaseQueues();
    }
  })();
  void completion.catch(() => undefined);
  const timeout = setTimeout(() => fail(new ProviderError("sarvam", "tts_first_audio_timeout", "Voice synthesis produced no prompt audio.", 504), "tts"), 20_000);
  try { await firstAudio; }
  finally { clearTimeout(timeout); }
  return { body, completion, cancel: () => aborter.abort() };
}
