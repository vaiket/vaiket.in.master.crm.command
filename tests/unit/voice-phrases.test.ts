import assert from "node:assert/strict";
import test from "node:test";
import { VoicePhrases } from "../../lib/ai/voice-phrases";

test("frames Hindi and English at natural boundaries without losing words", () => {
  const phrases = new VoicePhrases();
  const chunks = ["नमस्ते, आपकी seller profile ", "तैयार है। अब मैं ", "अगला कदम बताता हूँ.", " Thank you."];
  const output = chunks.flatMap(chunk => phrases.push(chunk)).concat(phrases.finish());
  assert.equal(output.join(" ").replace(/\s+/gu, " "), chunks.join("").replace(/\s+/gu, " ").trim());
  assert.ok(output.length >= 2);
});

test("bounds long unpunctuated text and total response", () => {
  const phrases = new VoicePhrases(80, 200);
  const output = phrases.push("word ".repeat(25)).concat(phrases.finish());
  assert.ok(output.every(phrase => phrase.length <= 80));
  assert.throws(() => phrases.push("x".repeat(201)), /limit/);
});

test("does not split a decimal number", () => {
  const phrases = new VoicePhrases();
  const output = phrases.push("The amount is 12.5 rupees, and the offer remains available today. ").concat(phrases.finish());
  assert.match(output.join(" "), /12\.5/);
});
