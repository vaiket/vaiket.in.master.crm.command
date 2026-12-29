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
