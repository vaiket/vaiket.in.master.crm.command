import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { reconcileActiveVobizCalls } from "../../../../../lib/telephony/vobiz-reconciliation";

/** Manager-triggered reconciliation. Only a matching completed provider CDR can close a missing callback. */
export async function POST() {
  const auth = await requireStaff(["manager", "admin"]);
  if (isAuthError(auth)) return auth;
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database unavailable." }, { status: 503 });
  try {
    const result = await reconcileActiveVobizCalls(admin);
    return NextResponse.json({ result,
      note: "Calls without a matching completed provider record remain blocked for review." });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Call-state reconciliation failed." }, { status: 503 });
  }
}
