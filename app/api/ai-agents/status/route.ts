import { NextResponse } from "next/server";
import { providerStatus } from "../../../../lib/ai/providers";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

export async function GET() {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  return NextResponse.json({ providers: providerStatus(), manualVobizDialingEnabled: process.env.TELEPHONY_DIALING_ENABLED === "true", asteriskDialingEnabled: false, cellularAudioVerified: false, whatsappEnabled: false });
}
