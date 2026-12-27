import { NextRequest, NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { readJsonBody } from "@/lib/server/request-body";

export async function POST(request: NextRequest) {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  const parsedBody = await readJsonBody(request, 2_000_000);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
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
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json(data);
}
