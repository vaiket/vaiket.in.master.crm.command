import { performance } from "node:perf_hooks";
import { VoicePhrases } from "./voice-phrases";

type TtsSession = { sendText(text: string): void; flush(): Promise<void>; close(): void };

/** Streams each completed phrase through one TTS connection while the LLM continues. */
export async function createVoiceAudioStream<T>(options: {
  openTts: (onAudio: (audio: Buffer) => void, signal: AbortSignal) => Promise<TtsSession>;
  runLlm: (onDelta: (delta: string) => void, signal: AbortSignal) => Promise<T>;
  onLlmComplete?: (answer: T) => Promise<void>;
  onLlmPartial?: (text: string) => Promise<void>;
  signal?: AbortSignal;
  onTrace?: (stage: "first_tts_phrase" | "first_audio", elapsedMs: number) => void;
}) {
  const started = performance.now();
  const aborter = new AbortController();
  const abortFromCaller = () => aborter.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (options.signal?.aborted) aborter.abort();
  const phrases = new VoicePhrases(100, 3000);
  let generatedText = "";
  const queue: string[] = [];
  let queueChars = 0;
  let finished = false;
  let wake: (() => void) | null = null;
  let firstAudioResolve!: () => void;
  let firstAudioReject!: (error: Error) => void;
  let firstAudioSeen = false;
  let streamClosed = false;
  let firstTtsPhraseSeen = false;
  const firstAudio = new Promise<void>((resolve, reject) => { firstAudioResolve = resolve; firstAudioReject = reject; });
  void firstAudio.catch(() => undefined);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel() { streamClosed = true; aborter.abort(); },
  }, new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }));
  let session: TtsSession | null = null;
  aborter.signal.addEventListener("abort", () => {
    wake?.();
    session?.close();
    if (!streamClosed) {
      streamClosed = true;
      if (!firstAudioSeen) firstAudioReject(new Error("Voice stream was cancelled."));
      try { controller.error(new Error("Voice stream was cancelled.")); } catch { /* stream already closed */ }
    }
  }, { once: true });
  const fail = (error: unknown) => {
    const failure = error instanceof Error ? error : new Error("Voice stream failed.");
    if (!firstAudioSeen) firstAudioReject(failure);
    if (!streamClosed) { streamClosed = true; controller.error(failure); }
    aborter.abort();
    session?.close();
    wake?.();
  };
  const pushAudio = (audio: Buffer) => {
    if (streamClosed || aborter.signal.aborted) return;
    if (!audio.length) return;
    if (audio.length > 64 * 1024 || (controller.desiredSize ?? 0) < audio.length) {
      fail(new Error("Voice audio queue exceeded its limit."));
      return;
    }
    controller.enqueue(new Uint8Array(audio));
    if (!firstAudioSeen) {
      firstAudioSeen = true;
      options.onTrace?.("first_audio", performance.now() - started);
      firstAudioResolve();
    }
  };
  const enqueue = (phrase: string) => {
    if (!phrase || aborter.signal.aborted) return;
    queue.push(phrase);
    queueChars += phrase.length;
    if (queue.length > 8 || queueChars > 1200) throw new Error("Voice text queue exceeded its limit.");
    wake?.();
  };
  let worker: Promise<void> | null = null;
  const take = async (): Promise<string | null> => {
    while (!queue.length && !finished && !aborter.signal.aborted) await new Promise<void>(resolve => { wake = resolve; });
    wake = null;
    const phrase = queue.shift();
    if (phrase) { queueChars -= phrase.length; return phrase; }
    return null;
  };
  const startWorker = () => (async () => {
    while (true) {
      const phrase = await take();
      if (phrase === null) return;
      if (!firstTtsPhraseSeen) {
        firstTtsPhraseSeen = true;
        options.onTrace?.("first_tts_phrase", performance.now() - started);
      }
      session!.sendText(phrase);
      await session!.flush();
    }
  })();
  let llmTask: Promise<T>;
  try {
    llmTask = options.runLlm(delta => {
      generatedText += delta;
      for (const phrase of phrases.push(delta)) enqueue(phrase);
    }, aborter.signal).then(async answer => {
      await options.onLlmComplete?.(answer);
      for (const phrase of phrases.finish()) enqueue(phrase);
      finished = true;
      const resume = wake as (() => void) | null;
      resume?.();
      return answer;
    }).catch(async error => {
      if (generatedText.trim()) await options.onLlmPartial?.(generatedText.trim()).catch(() => undefined);
      fail(error);
      throw error;
    });
    void llmTask.catch(() => undefined);
  } catch (error) {
    options.signal?.removeEventListener("abort", abortFromCaller);
    fail(error);
    throw error;
  }
  try {
    session = await options.openTts(pushAudio, aborter.signal);
    if (aborter.signal.aborted) throw new Error("Voice stream was cancelled.");
    worker = startWorker();
    void worker.catch(fail);
  } catch (error) {
    fail(error);
    options.signal?.removeEventListener("abort", abortFromCaller);
    throw error;
  }
  const completion = (async () => {
    try {
      const answer = await llmTask;
      await worker;
      if (!firstAudioSeen) throw new Error("Voice synthesis produced no audio.");
      if (!streamClosed) { streamClosed = true; controller.close(); }
      return answer;
    } catch (error) { fail(error); throw error; }
    finally { session?.close(); options.signal?.removeEventListener("abort", abortFromCaller); }
  })();
  void completion.catch(() => undefined);
  const timeout = setTimeout(() => fail(new Error("Voice synthesis produced no prompt audio.")), 20_000);
  try { await firstAudio; }
  finally { clearTimeout(timeout); }
  return { body, completion, cancel: () => aborter.abort() };
}
