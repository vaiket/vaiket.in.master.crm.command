import { NextRequest, NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../../lib/server/auth";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id)) return NextResponse.json({ error: "Invalid import ID." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_compensate_import", { p_import_id: id });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json(data);
}
