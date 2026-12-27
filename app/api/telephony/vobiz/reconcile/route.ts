import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { createAdminClient } from "../../../../../lib/supabase/admin";

/** Manager-triggered local reconciliation. Unknown carrier states stay blocked for review. */
export async function POST() {
  const auth = await requireStaff(["manager", "admin"]);
  if (isAuthError(auth)) return auth;
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database unavailable." }, { status: 503 });
  const { data, error } = await admin.rpc("crm_reconcile_vobiz_state");
  if (error) return NextResponse.json({ error: "Call-state reconciliation failed." }, { status: 503 });
  return NextResponse.json({ result: data, note: "Unconfirmed carrier starts require provider CDR review before redial." });
}
