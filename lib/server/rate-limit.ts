import { NextResponse } from "next/server";

const entries = new Map<string, { count: number; resetAt: number }>();

/** Single-process throttle. The VPS ingress should also enforce a shared IP limit. */
export function rateLimit(key: string, maximum: number, windowMs = 60_000): NextResponse | null {
  const now = Date.now();
  if (entries.size > 10_000) {
    for (const [name, value] of entries) if (value.resetAt <= now) entries.delete(name);
    while (entries.size > 10_000) entries.delete(entries.keys().next().value!);
  }
  const current = entries.get(key);
  if (!current || current.resetAt <= now) {
    entries.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  if (++current.count <= maximum) return null;
  return NextResponse.json({ error: "Too many requests." }, {
    status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((current.resetAt - now) / 1000))) },
  });
}
