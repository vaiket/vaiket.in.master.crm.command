import { NextRequest, NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../lib/server/auth";

export async function GET(request: NextRequest) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const query = request.nextUrl.searchParams;
  const page = Math.max(1, Number.parseInt(query.get("page") ?? "1", 10) || 1);
  const { data, error } = await staff.client.rpc("crm_list_businesses", {
    p_query: (query.get("query") ?? "").slice(0, 100),
    p_city: (query.get("city") ?? "").slice(0, 100),
    p_category: (query.get("category") ?? "").slice(0, 100),
    p_phone_filter: query.get("phone") ?? "all",
    p_page: page,
    p_page_size: 25,
  });
  if (error) return NextResponse.json({ error: "Unable to load businesses." }, { status: 500 });
  return NextResponse.json(data);
}
