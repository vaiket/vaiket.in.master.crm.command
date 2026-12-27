import { NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { readJsonBody } from "../../../../lib/server/request-body";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Bind an already invited Auth user to an employee role. Only an existing admin can provision. */
export async function POST(request: Request) {
  const auth = await requireStaff(["admin"]);
  if (isAuthError(auth)) return auth;
  const parsed = await readJsonBody(request, 4_096);
  if (parsed.error) return parsed.error;
  const body = parsed.data as { userId?: unknown; fullName?: unknown; role?: unknown } | null;
  if (!body || typeof body.userId !== "string" || !uuid.test(body.userId) ||
      typeof body.fullName !== "string" || body.fullName.trim().length < 1 || body.fullName.length > 120 ||
      (body.role !== "agent" && body.role !== "manager")) {
    return NextResponse.json({ error: "A valid existing user, name, and employee role are required." }, { status: 400 });
  }
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Provisioning service unavailable." }, { status: 503 });
  const { data: user, error: userError } = await admin.auth.admin.getUserById(body.userId);
  if (userError || !user.user || user.user.is_anonymous) return NextResponse.json({ error: "Invited Auth user not found." }, { status: 404 });
  const { data: existing, error: lookupError } = await admin.from("profiles").select("id").eq("id", body.userId).maybeSingle();
  if (lookupError) return NextResponse.json({ error: "Provisioning service unavailable." }, { status: 503 });
  if (existing) return NextResponse.json({ error: "Employee is already provisioned." }, { status: 409 });
  const { error } = await admin.rpc("crm_provision_employee", {
    p_actor_id: auth.userId, p_employee_id: body.userId, p_full_name: body.fullName.trim(), p_role: body.role,
  });
  if (error) return NextResponse.json({ error: "Employee provisioning failed." }, { status: 503 });
  return NextResponse.json({ employeeId: body.userId, role: body.role }, { status: 201 });
}
