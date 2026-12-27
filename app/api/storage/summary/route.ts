import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "@/lib/server/auth";
export async function GET() {
  const staff = await requireStaff(["manager", "admin"]);
  if (isAuthError(staff)) return staff;
  const { data, error } = await staff.client.rpc("crm_recording_storage_summary");
  if (error || !data) return NextResponse.json({ error: "Storage summary unavailable." }, { status: 503 });
  const summary = data as { usedBytes: number; recordingCount: number; minutes: number };
  const used = summary.usedBytes;
  const limit = Number(process.env.RECORDING_STORAGE_LIMIT_BYTES ?? 5368709120);
  return NextResponse.json({ usedBytes: used, limitBytes: limit, remainingBytes: Math.max(0, limit - used),
    recordingCount: summary.recordingCount, minutes: summary.minutes,
    warning: used >= limit ? "100" : used >= limit * 0.9 ? "90" : used >= limit * 0.8 ? "80" : null });
}
