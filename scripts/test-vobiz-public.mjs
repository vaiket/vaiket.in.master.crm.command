import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { config } from "dotenv";
import WebSocket from "ws";

config({ path: ".env.local" });
const callback = process.env.VOBIZ_ANSWER_URL;
const authToken = process.env.VOBIZ_AUTH_TOKEN;
if (!callback || !authToken) throw new Error("Public Vobiz callback URL or token is not configured.");
const answer = new URL(callback);
answer.searchParams.set("agentId", "00000000-0000-4000-8000-000000000001");
answer.searchParams.set("conversationId", "00000000-0000-4000-8000-000000000002");
answer.searchParams.set("direction", "outgoing");
answer.searchParams.set("recordingConsent", "false");
const baseUrl = `${answer.protocol}//${answer.host}${answer.pathname}`;
const nonce = BigInt(`0x${randomBytes(10).toString("hex")}`).toString().padStart(20, "0");
const signature = createHmac("sha256", authToken).update(`${baseUrl}.${nonce}`).digest("base64");

const rejected = await fetch(answer, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-vobiz-signature-v3": "invalid", "x-vobiz-signature-v3-nonce": nonce }, body: new URLSearchParams({ CallUUID: "simulated-rejected-call" }) });
assert.equal(rejected.status, 401, "unsigned public callback was not rejected");

const accepted = await fetch(answer, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-vobiz-signature-v3": signature, "x-vobiz-signature-v3-nonce": nonce }, body: new URLSearchParams({ CallUUID: "simulated-public-ws-call", Direction: "outbound" }) });
assert.equal(accepted.status, 200, `signed callback failed with HTTP ${accepted.status}`);
const xml = await accepted.text();
const match = xml.match(/<Stream[^>]*>([^<]+)<\/Stream>/);
assert.ok(match, "signed answer callback did not return a Vobiz Stream instruction");
assert.match(xml, /bidirectional="true"/, "Vobiz stream is not bidirectional");
assert.match(xml, /audioTrack="inbound"/, "Vobiz inbound track is not explicit");
assert.match(xml, /keepCallAlive="true"/, "Vobiz stream does not keep the call alive");
assert.match(xml, /statusCallbackUrl="https:/, "Vobiz stream lifecycle callback is not configured");
const wsUrl = new URL(match[1].replaceAll("&amp;", "&"));
assert.equal(wsUrl.protocol, "wss:");
const socket = new WebSocket(wsUrl);
await once(socket, "open");
socket.close();
await once(socket, "close");
console.log("Public Vobiz simulation passed: invalid webhook rejected, V3-signed HTTPS answer returned WSS media URL, and signed WSS session authenticated.");
