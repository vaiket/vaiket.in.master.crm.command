import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { signCallbackContext, validCallbackContext } from "../../lib/telephony/callback-context";
import { normalizeVobizStatus, vobizEventKey, vobizEventTime } from "../../lib/telephony/vobiz-callback";

const priorSecret = process.env.VOBIZ_CALLBACK_CONTEXT_SECRET;
before(() => { process.env.VOBIZ_CALLBACK_CONTEXT_SECRET = "local-test-only-secret"; });
after(() => { if (priorSecret === undefined) delete process.env.VOBIZ_CALLBACK_CONTEXT_SECRET; else process.env.VOBIZ_CALLBACK_CONTEXT_SECRET = priorSecret; });

test("outgoing callback context rejects changed parameters", () => {
  const url = new URL("https://localhost/api/telephony/vobiz/answer?agentId=a&conversationId=c&direction=outgoing&recordingConsent=false&silenceTimeoutSeconds=45&aiRetryAttempts=1");
  signCallbackContext(url);
  assert.equal(validCallbackContext(url), true);
  url.searchParams.set("recordingConsent", "true");
  assert.equal(validCallbackContext(url), false);
});

test("outgoing callback context expires", () => {
  const url = new URL("https://localhost/api/telephony/vobiz/answer?agentId=a&conversationId=c&direction=outgoing&recordingConsent=false&silenceTimeoutSeconds=45&aiRetryAttempts=1");
  signCallbackContext(url);
  url.searchParams.set("ctxExpires", String(Date.now() - 1));
  assert.equal(validCallbackContext(url), false);
});

test("provider status and event time normalization are stable", () => {
  assert.equal(normalizeVobizStatus({ CallStatus: "completed" }), "completed");
  assert.equal(normalizeVobizStatus({ CallStatus: "ringing" }), "ringing");
  const fallback = new Date("2026-12-27T00:00:00Z");
  assert.equal(vobizEventTime({}, fallback).toISOString(), fallback.toISOString());
  assert.equal(vobizEventKey({ CallUUID: "mock-call", CallStatus: "completed" }),
    vobizEventKey({ CallUUID: "mock-call", CallStatus: "completed" }));
});
