import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

function routes(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? routes(path) : entry.name === "route.ts" ? [path] : [];
  });
}

test("each non-health API route declares a staff or provider authentication boundary", () => {
  const missing = routes("app/api").filter(path => !path.includes("api\\health\\") && !path.includes("api/health/"))
    .filter(path => !/requireStaff\(|saveKnowledgeItem\(|validVobizSignature\(|authorized\(request\)/.test(readFileSync(path, "utf8")));
  assert.deepEqual(missing, []);
});
