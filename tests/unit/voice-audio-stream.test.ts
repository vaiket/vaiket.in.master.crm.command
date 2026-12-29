import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceAudioStream, voiceAudioQueueSnapshot } from "../../lib/ai/voice-audio-stream";
import { ProviderError } from "../../lib/ai/provider-error";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("first audio is available before the full LLM answer", async () => {
  let llmComplete = false;
  const submitted: string[] = [];
  const stream = await createVoiceAudioStream({
    openTts: async onAudio => ({
      sendText(text) { submitted.push(text); },
      async flush() { await pause(2); onAudio(Buffer.from([0xff, 0x7f])); },
      close() {},
    }),
    runLlm: async onDelta => {
      onDelta("नमस्ते, आपकी seller profile तैयार है। ");
      await pause(30);
      llmComplete = true;
      onDelta("अब अगला कदम बताता हूँ।");
      return { text: "complete" };
    },
  });
  assert.equal(llmComplete, false);
  const reader = stream.body.getReader();
  assert.deepEqual([...((await reader.read()).value ?? [])], [0xff, 0x7f]);
  assert.deepEqual(await stream.completion, { text: "complete" });
  assert.ok(submitted.length >= 2);
  while (!(await reader.read()).done) { /* drain the bounded tail */ }
  reader.releaseLock();
});

test("LLM generation starts while the Sarvam WebSocket is still connecting", async () => {
  let allowTtsOpen!: () => void;
  let llmStarted = false;
  const gate = new Promise<void>(resolve => { allowTtsOpen = resolve; });
  const creation = createVoiceAudioStream({
    openTts: async onAudio => {
      await gate;
      return { sendText() {}, async flush() { onAudio(Buffer.from([0xff])); }, close() {} };
    },
    runLlm: async onDelta => { llmStarted = true; onDelta("Hello, I have your account details ready. "); return "done"; },
  });
  await pause(0);
  assert.equal(llmStarted, true);
  allowTtsOpen();
  const stream = await creation;
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).value?.length, 1);
  await stream.completion;
  while (!(await reader.read()).done) { /* release final buffered bytes */ }
  reader.releaseLock();
});

test("cancellation stops an active LLM turn", async () => {
  const aborter = new AbortController();
  let closed = false;
  const stream = await createVoiceAudioStream({
    signal: aborter.signal,
    openTts: async onAudio => ({
      sendText() {},
      async flush() { onAudio(Buffer.from([0xff])); },
      close() { closed = true; },
    }),
    runLlm: async (onDelta, signal) => {
      onDelta("Hello, I can help with your account. ");
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      return "unreachable";
    },
  });
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).value?.length, 1);
  aborter.abort();
  await assert.rejects(stream.completion, /cancelled/);
  assert.equal(closed, true);
  await reader.cancel().catch(() => undefined);
});

test("client cancellation closes the active TTS session", async () => {
  let closed = false;
  const stream = await createVoiceAudioStream({
    openTts: async (onAudio, signal) => ({ sendText() {}, async flush() {
      onAudio(Buffer.from([0xff]));
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    }, close() { closed = true; } }),
    runLlm: async onDelta => { onDelta("A complete phrase. "); return "done"; },
  });
  const reader = stream.body.getReader();
  await reader.cancel();
  assert.equal(closed, true);
  await assert.rejects(stream.completion);
  reader.releaseLock();
  assert.equal(voiceAudioQueueSnapshot().activeStreams, 0);
});

test("text backlog is bounded", async () => {
  await assert.rejects(createVoiceAudioStream({
    openTts: async () => ({ sendText() {}, async flush() { await pause(1000); }, close() {} }),
    runLlm: async onDelta => { onDelta("one long sentence without punctuation ".repeat(100)); return "too long"; },
  }), /limit/);
});

test("Sarvam disconnect fails the stream and releases its bounded queue accounting", async () => {
  let closed = false;
  const baseline = voiceAudioQueueSnapshot();
  await assert.rejects(createVoiceAudioStream({
    openTts: async () => ({ sendText() {}, async flush() { throw new Error("synthetic Sarvam socket disconnect"); }, close() { closed = true; } }),
    runLlm: async onDelta => { onDelta("A complete phrase. "); return "done"; },
  }), /synthetic Sarvam socket disconnect/u);
  assert.equal(closed, true);
  const after = voiceAudioQueueSnapshot();
  assert.equal(after.activeStreams, baseline.activeStreams, JSON.stringify({ baseline, after }));
  assert.equal(after.textPhrases, baseline.textPhrases, JSON.stringify({ baseline, after }));
  assert.equal(after.textCharacters, baseline.textCharacters, JSON.stringify({ baseline, after }));
  assert.equal(after.audioBytes, baseline.audioBytes, JSON.stringify({ baseline, after }));
});

test("audio queue metrics return to their baseline after the client drains playback", async () => {
  const baseline = voiceAudioQueueSnapshot();
  const stream = await createVoiceAudioStream({
    openTts: async onAudio => ({ sendText() {}, async flush() { onAudio(Buffer.alloc(320, 0xff)); }, close() {} }),
    runLlm: async onDelta => { onDelta("A completed phrase. "); return "done"; },
  });
  const reader = stream.body.getReader();
  let received = 0;
  while (true) { const chunk = await reader.read(); if (chunk.done) break; received += chunk.value.length; }
  await stream.completion;
  reader.releaseLock();
  assert.equal(received, 320);
  const after = voiceAudioQueueSnapshot();
  assert.equal(after.activeStreams, baseline.activeStreams, JSON.stringify({ baseline, after }));
  assert.equal(after.textPhrases, baseline.textPhrases, JSON.stringify({ baseline, after }));
  assert.equal(after.textCharacters, baseline.textCharacters, JSON.stringify({ baseline, after }));
  assert.equal(after.audioBytes, baseline.audioBytes, JSON.stringify({ baseline, after }));
  assert.ok(after.peakAudioBytes >= 320);
  assert.equal(after.producedAudioBytes - baseline.producedAudioBytes, 320);
  assert.equal(after.deliveredAudioBytes - baseline.deliveredAudioBytes, 320);
  assert.ok(after.sentTtsPhrases > baseline.sentTtsPhrases);
});

test("an empty Sarvam response reports a precise TTS failure", async () => {
  await assert.rejects(createVoiceAudioStream({
    openTts: async () => ({ sendText() {}, async flush() {}, close() {} }),
    runLlm: async onDelta => { onDelta("A complete phrase. "); return "done"; },
  }), (error: unknown) => error instanceof ProviderError && error.provider === "sarvam" && error.code === "tts_empty_audio");
});

test("a live reader finishes after the final asynchronous TTS chunk", async () => {
  const aborter = new AbortController();
  const before = voiceAudioQueueSnapshot();
  const stream = await createVoiceAudioStream({
    signal: aborter.signal,
    openTts: async onAudio => ({ sendText() {}, async flush() {
      onAudio(Buffer.alloc(160, 0x55));
      await pause(15);
    }, close() {} }),
    runLlm: async onDelta => { onDelta("A complete phrase. "); return "done"; },
  });
  const reader = stream.body.getReader();
  const readAll = (async () => { let bytes = 0; while (true) { const next = await reader.read(); if (next.done) return bytes; bytes += next.value.length; } })();
  const outcome = await Promise.race([readAll, pause(100).then(() => "timeout" as const)]);
  if (outcome === "timeout") aborter.abort();
  assert.equal(outcome, 160, "the stream did not close after its final delivered chunk");
  await stream.completion;
  assert.equal(voiceAudioQueueSnapshot().deliveredAudioBytes - before.deliveredAudioBytes, 160);
  reader.releaseLock();
});

test("a pending reader receives later audio chunks and the stream closes", async () => {
  const before = voiceAudioQueueSnapshot();
  const stream = await createVoiceAudioStream({
    openTts: async onAudio => ({
      sendText() {},
      async flush() { await pause(15); onAudio(Buffer.alloc(160, 0x55)); },
      close() {},
    }),
    runLlm: async onDelta => {
      onDelta("Hello, this is the first phrase. ");
      await pause(40);
      onDelta("और यह दूसरा जवाब है।");
      return "done";
    },
  });
  const reader = stream.body.getReader();
  const received: number[] = [];
  const drain = (async () => {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      received.push(next.value.byteLength);
    }
  })();
  const outcome = await Promise.race([drain.then(() => "complete"), pause(300).then(() => "timeout")]);
  if (outcome === "timeout") stream.cancel();
  assert.equal(outcome, "complete");
  await stream.completion;
  assert.deepEqual(received, [160, 160]);
  assert.equal(voiceAudioQueueSnapshot().deliveredAudioBytes - before.deliveredAudioBytes, 320);
  reader.releaseLock();
});

test("a pre-audio TTS failure is identified without spooling cancelled LLM text", async () => {
  const failures: string[] = [];
  let partials = 0;
  await assert.rejects(createVoiceAudioStream({
    openTts: async () => { await pause(5); throw new ProviderError("sarvam", "ws_send_failed", "Synthetic WebSocket failure.", 503); },
    runLlm: async (onDelta, signal) => {
      onDelta("A partial phrase from the cancelled first attempt. ");
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      return "unreachable";
    },
    onFailure: (_error, stage) => failures.push(stage),
    onLlmPartial: async () => { partials++; },
  }), (error: unknown) => error instanceof ProviderError && error.code === "ws_send_failed");
  await pause(0);
  assert.ok(failures.includes("tts"));
  assert.equal(partials, 0);
});
