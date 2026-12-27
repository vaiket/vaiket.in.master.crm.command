import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  const staff = await requireStaff(); if (isAuthError(staff)) return staff;
  const { id } = await params;
  const { data, error } = await staff.client.from("knowledge_base_categories").select("*").eq("knowledge_base_id", id).order("sort_order").order("name");
  if (error) return NextResponse.json({ error: "Unable to load categories." }, { status: 500 });
  return NextResponse.json({ categories: data ?? [] });
}
export async function POST(request: Request, { params }: Context) {
  const staff = await requireStaff(["manager", "admin"]); if (isAuthError(staff)) return staff;
  const { id } = await params;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Category name is required." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_save_knowledge_category", { p_base_id: id, p_id: null, p_values: body });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ category: data }, { status: 201 });
}
export async function PATCH(request: Request, { params }: Context) {
  const staff = await requireStaff(["manager", "admin"]); if (isAuthError(staff)) return staff;
  const { id } = await params;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body || typeof body.categoryId !== "string") return NextResponse.json({ error: "Category ID is required." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_save_knowledge_category", { p_base_id: id, p_id: body.categoryId, p_values: body });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ category: data });
}
