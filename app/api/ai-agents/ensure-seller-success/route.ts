import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

const knowledgeBaseName = "Vaiket Seller Success Knowledge Base";
export async function POST() {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  const { data: bases, error: lookupError } = await staff.client.from("knowledge_bases")
    .select("id,name").ilike("name", knowledgeBaseName);
  if (lookupError) return NextResponse.json({ error: "Knowledge base lookup failed." }, { status: 500 });
  const base = (bases ?? []).find((item) => item.name.trim().toLowerCase() === knowledgeBaseName.toLowerCase());
  if (!base) return NextResponse.json({ error: `The exact “${knowledgeBaseName}” was not found.` }, { status: 409 });
  const { data, error } = await staff.client.rpc("crm_ensure_seller_success", { p_base_id: base.id });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  const result = data as { agent: unknown; alreadyExisted: boolean };
  return NextResponse.json({ agent: result.agent, alreadyExisted: result.alreadyExisted, knowledgeBase: base.name },
    { status: result.alreadyExisted ? 200 : 201 });
}
