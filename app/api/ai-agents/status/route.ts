import { NextResponse } from "next/server";
import { providerStatus } from "../../../../lib/ai/providers";

export async function GET() {
  return NextResponse.json({ providers: providerStatus(), dialingEnabled: false, whatsappEnabled: false });
}
