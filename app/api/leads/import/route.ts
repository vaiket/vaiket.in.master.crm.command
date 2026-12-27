import { NextRequest, NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

export async function POST(request: NextRequest) {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  if (Number(request.headers.get("content-length") ?? 0) > 2_000_000) {
    return NextResponse.json({ error: "Import exceeds 2 MB." }, { status: 413 });
  }
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }
  const rows = body.rows;
  if (!Array.isArray(rows) || rows.length > 500 || !rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
    return NextResponse.json({ error: "Import must contain at most 500 parsed rows." }, { status: 400 });
  }
  if (typeof body.fileName !== "string" || typeof body.summary !== "object" || !body.summary || typeof body.mapping !== "object" || !body.mapping) {
    return NextResponse.json({ error: "Invalid import metadata." }, { status: 400 });
  }
  const { data, error } = await staff.client.rpc("crm_import_business_dataset", {
    p_rows: rows,
    p_summary: body.summary,
    p_mapping: body.mapping,
    p_file_name: body.fileName.slice(0, 255),
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(data);
}
