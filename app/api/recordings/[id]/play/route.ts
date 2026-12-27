import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { getRecordingUrl } from "../../../../../lib/tigris/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id)) return NextResponse.json({ error: "Invalid recording ID." }, { status: 400 });
  const { data, error } = await staff.client.from("recordings").select("object_key,status").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: "Recording lookup failed." }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Recording not found." }, { status: 404 });
  if (data.status !== "ready" || !data.object_key) return NextResponse.json({ error: "Recording is not ready." }, { status: 409 });
  try { return NextResponse.json({ url: await getRecordingUrl(data.object_key) }); }
  catch { return NextResponse.json({ error: "Recording playback is unavailable." }, { status: 503 }); }
}
