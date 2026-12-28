import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { updateSession } from "../../lib/supabase/update-session";

test("authenticated session refresh preserves cookies during canonical redirect", async () => {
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
  const calls: string[] = [];
  const now = Math.floor(Date.now() / 1000);

  const user = {
    id: "11111111-1111-4111-8111-111111111111",
    aud: "authenticated",
    role: "authenticated",
    email: "test@example.invalid",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };

  function token(exp: number) {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");

    return [
      encode({ alg: "HS256", typ: "JWT" }),
      encode({ sub: user.id, exp, aud: "authenticated" }),
      "test-signature",
    ].join(".");
  }

  const session = {
    access_token: token(now - 600),
    refresh_token: "fake-refresh-token",
    expires_at: now - 600,
    expires_in: 3600,
    token_type: "bearer",
    user,
  };

  try {
    Object.assign(process.env, config);

    globalThis.fetch = async (input) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      );

      calls.push(url.pathname);

      assert.equal(url.origin, "https://test.supabase.co");

      if (url.pathname === "/auth/v1/token") {
        return Response.json({
          ...session,
          access_token: token(now + 3600),
          refresh_token: "refreshed-test-token",
          expires_at: now + 3600,
        });
      }

      if (url.pathname === "/auth/v1/user") {
        return Response.json(user);
      }

      throw new Error(`Unexpected mocked request: ${url.pathname}`);
    };

    const request = new NextRequest(
      "https://localhost:5000/login"
    );

    request.cookies.set(
      "sb-test-auth-token",
      "base64-" + Buffer.from(
        JSON.stringify(session)
      ).toString("base64url")
    );

    const response = await updateSession(request);

    assert.equal(response.status, 307);
    assert.equal(
      response.headers.get("location"),
      "https://command.vaiket.in/"
    );

    assert.ok(calls.includes("/auth/v1/token"));

    const refreshedCookie = response.cookies
      .getAll()
      .find(cookie =>
        cookie.name.startsWith("sb-test-auth-token") &&
        cookie.value.startsWith("base64-")
      );

    assert.ok(refreshedCookie, "Refreshed session cookie missing");

    const refreshed = JSON.parse(
      Buffer.from(
        refreshedCookie.value.slice(7),
        "base64url"
      ).toString()
    );

    assert.equal(
      refreshed.refresh_token,
      "refreshed-test-token"
    );
  } finally {
    globalThis.fetch = originalFetch;

    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
