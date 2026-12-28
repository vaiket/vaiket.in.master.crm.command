import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const base = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  NODE_ENV: "production" as const,
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
  SUPABASE_SECRET_KEY: "test-server-key",
  VOBIZ_TURN_SPOOL_DIR: join(tmpdir(), "vaiket-production-env-test-spool"),
  TELEPHONY_DIALING_ENABLED: "false",
  VOBIZ_MEDIA_SIMULATION: "false",
  DIALING_ENABLED: "false",
  AI_SPENDING_ENABLED: "false",
  AI_SPENDING_KILL_SWITCH: "true",
  VOBIZ_MEDIA_SECRET: "a".repeat(64),
  VOBIZ_CALLBACK_CONTEXT_SECRET: "b".repeat(64),
  VOBIZ_EDGE_SECRET: "c".repeat(64),
  VOBIZ_CRM_INTERNAL_ORIGIN: "http://127.0.0.1:3000",
  VOBIZ_ANSWER_URL: "https://voice.vaiket.in/api/telephony/vobiz/answer",
  VOBIZ_STATUS_CALLBACK_URL: "https://voice.vaiket.in/api/telephony/vobiz/events",
  VOBIZ_MEDIA_WS_URL: "wss://voice.vaiket.in/ws",
};

const check = (extra: Record<string, string> = {}) => spawnSync(process.execPath,
  [fileURLToPath(new URL("../../scripts/check-production-env.mjs", import.meta.url))],
  { encoding: "utf8", cwd: tmpdir(), env: { ...base, ...extra } });

test("production config accepts the intended voice domain with dialing disabled", () => {
  assert.equal(check().status, 0);
});

test("production config rejects temporary tunnels and localhost callbacks", () => {
  assert.equal(check({ VOBIZ_ANSWER_URL: "https://test.trycloudflare.com/api/telephony/vobiz/answer" }).status, 1);
  assert.equal(check({ VOBIZ_STATUS_CALLBACK_URL: "http://127.0.0.1:8787/api/telephony/vobiz/events" }).status, 1);
});

test("dialing cannot be enabled without required credentials", () => {
  assert.equal(check({ TELEPHONY_DIALING_ENABLED: "true" }).status, 1);
});

test("production rejects weak, reused secrets and public internal origins", () => {
  assert.equal(check({ VOBIZ_EDGE_SECRET: "short" }).status, 1);
  assert.equal(check({ VOBIZ_EDGE_SECRET: base.VOBIZ_MEDIA_SECRET }).status, 1);
  assert.equal(check({ VOBIZ_CRM_INTERNAL_ORIGIN: "https://example.com" }).status, 1);
  assert.equal(check({ VOBIZ_MEDIA_WS_URL: "wss://voice.vaiket.in/ws?unsafe=1" }).status, 1);
  assert.equal(check({ DIALING_ENABLED: "true" }).status, 1);
});

test("edge validation requires persistent spool and provider authentication", () => {
  const run = (extra: Record<string, string>) => spawnSync(process.execPath,
    [fileURLToPath(new URL("../../scripts/check-production-env.mjs", import.meta.url)), "--edge"],
    { encoding: "utf8", cwd: tmpdir(), env: { ...base, VOBIZ_AUTH_TOKEN: "provider-token",
      VOBIZ_RECORDING_SPOOL_DIR: join(tmpdir(), "voice-spool"), ...extra } });
  assert.equal(run({}).status, 0);
  assert.equal(run({ VOBIZ_AUTH_TOKEN: "" }).status, 1);
  assert.equal(run({ VOBIZ_RECORDING_SPOOL_DIR: "relative" }).status, 1);
});
