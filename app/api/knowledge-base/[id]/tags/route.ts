import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  const staff = await requireStaff(); if (isAuthError(staff)) return staff;
  const { id } = await params;
  const { data, error } = await staff.client.from("knowledge_base_tags").select("*").eq("knowledge_base_id", id).order("name");
  if (error) return NextResponse.json({ error: "Unable to load tags." }, { status: 500 });
  return NextResponse.json({ tags: data ?? [] });
}
export async function POST(request: Request, { params }: Context) {
  const staff = await requireStaff(["manager", "admin"]); if (isAuthError(staff)) return staff;
  const { id } = await params;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Tag name is required." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_save_knowledge_tag", { p_base_id: id, p_name: body.name });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ tag: data }, { status: 201 });
}
