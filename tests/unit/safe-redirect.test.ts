import assert from "node:assert/strict";
import { test } from "node:test";
import { safeRedirectPath } from "../../lib/supabase/safe-redirect";

test("login accepts safe internal destinations", () => {
  for (const path of [
    "/",
    "/dashboard",
    "/leads",
    "/businesses",
    "/leads?page=2",
    "/dashboard#overview",
  ]) {
    assert.equal(safeRedirectPath(path), path);
  }
});

test("login rejects external and malformed destinations", () => {
  for (const path of [
    null,
    "",
    "https://example.com",
    "//example.com",
    "///example.com",
    "/\\example.com",
    "javascript:alert(1)",
    "data:text/html,test",
    "/\n/example.com",
    "/\t/example.com",
    "/a/..//example.com",
  ]) {
    assert.equal(safeRedirectPath(path), "/");
  }
});
