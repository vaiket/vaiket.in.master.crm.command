import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../lib/server/auth";

export async function GET() {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const { data, error } = await staff.client.from("knowledge_bases").select("*").order("updated_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Unable to load knowledge bases." }, { status: 500 });
  return NextResponse.json({ knowledgeBases: data ?? [] });
}

export async function POST(request: Request) {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Knowledge base name is required." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_save_knowledge_base", { p_id: null, p_values: body });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ knowledgeBase: data }, { status: 201 });
}
