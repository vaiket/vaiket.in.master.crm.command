import { NextResponse } from "next/server";
import { createAdminClient } from "../supabase/admin";
import { createClient } from "../supabase/server";
import { rateLimit } from "./rate-limit";

export type StaffRole = "agent" | "manager" | "admin";
export type StaffContext = {
  client: Awaited<ReturnType<typeof createClient>>;
  userId: string;
  role: StaffRole;
};

/** Check the server-verified session and the authoritative profile role. */
export async function requireStaff(allowed: readonly StaffRole[] = ["agent", "manager", "admin"]): Promise<StaffContext | NextResponse> {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Authorization service unavailable." }, { status: 503 });
  const { data: profile, error } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (error) return NextResponse.json({ error: "Authorization service unavailable." }, { status: 503 });
  const role = profile?.role as StaffRole | undefined;
  if (!role || !allowed.includes(role)) return NextResponse.json({ error: "Insufficient permissions." }, { status: 403 });
  const limited = rateLimit(`staff:${user.id}`, 300);
  if (limited) return limited;
  return { client, userId: user.id, role };
}

export function isAuthError(value: StaffContext | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}
