import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceAudioStream } from "../../lib/ai/voice-audio-stream";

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

test("text backlog is bounded", async () => {
  await assert.rejects(createVoiceAudioStream({
    openTts: async () => ({ sendText() {}, async flush() { await pause(1000); }, close() {} }),
    runLlm: async onDelta => { onDelta("one long sentence without punctuation ".repeat(100)); return "too long"; },
  }), /limit/);
});
