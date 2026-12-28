import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { updateSession } from "../../lib/supabase/update-session";

test("protected routes fail closed without Supabase configuration", async () => {
  const names = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  ];

  const previous = names.map(name => process.env[name]);

  try {
    names.forEach(name => delete process.env[name]);

    for (const path of ["/dashboard", "/api/leads", "/api/businesses"]) {
      const request = new NextRequest(
        `https://command.vaiket.in${path}`
      );

      const response = await updateSession(request);
      assert.equal(response.status, 503);
    }
  } finally {
    names.forEach((name, i) => {
      const value = previous[i];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
});

test("health endpoint bypasses unrelated session lookup", async () => {
  const request = new NextRequest(
    "https://command.vaiket.in/api/health/ready"
  );

  const response = await updateSession(request);
  assert.equal(response.status, 200);
});

test("unauthenticated redirects use canonical origin despite hostile headers", async () => {
  const config = {
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-only-key",
    CRM_PUBLIC_ORIGIN: "https://command.vaiket.in",
    NODE_ENV: "production",
  };

  const previous = new Map(
    Object.keys(config).map(name => [name, process.env[name]])
  );

  const originalFetch = globalThis.fetch;
  let networkCalls = 0;

  try {
    Object.assign(process.env, config);

    globalThis.fetch = async () => {
      networkCalls++;
      throw new Error("Unexpected network request");
    };

    const request = new NextRequest(
      "https://localhost:5000/dashboard",
      {
        headers: {
          host: "attacker.example",
          "x-forwarded-host": "attacker.example",
          "x-forwarded-proto": "http",
        },
      }
    );

    const response = await updateSession(request);

    assert.equal(response.status, 307);
    assert.equal(
      response.headers.get("location"),
      "https://command.vaiket.in/login?next=%2Fdashboard"
    );

    process.env.CRM_PUBLIC_ORIGIN = "https://attacker.example";

    const rejected = await updateSession(request);
    assert.equal(rejected.status, 503);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;

    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
