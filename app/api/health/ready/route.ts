import { NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const admin = createAdminClient();
    if (!admin) throw new Error("No database client");
    const check = await admin.from("profiles").select("id").limit(1).abortSignal(AbortSignal.timeout(3000));
    if (check.error) throw new Error("Database check failed");
    return NextResponse.json({ ready: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ready: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
