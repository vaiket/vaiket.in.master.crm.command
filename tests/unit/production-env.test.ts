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
