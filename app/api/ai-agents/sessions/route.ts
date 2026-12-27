import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

export async function GET(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const client = staff.client;
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const { data, error } = await client.from("conversations").select("id,ai_agent_id,status,last_message_at,created_at,conversation_messages(id,sender,content,latency_ms,created_at)").eq("id", id).eq("session_type", "browser_test").single();
    if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 404 });
    return NextResponse.json({ session: data });
  }
  const { data, error } = await client.from("conversations").select("id,ai_agent_id,status,last_message_at,created_at,conversation_messages(id,sender,content,latency_ms,created_at)").eq("session_type", "browser_test").order("updated_at", { ascending: false }).limit(20);
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  return NextResponse.json({ sessions: data ?? [] });
}
