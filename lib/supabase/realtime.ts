import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

export function subscribeToTable(client: SupabaseClient<Database>, table: string, onChange: () => void) {
  const channel = client.channel(`realtime:${table}`).on("postgres_changes", { event: "*", schema: "public", table }, onChange).subscribe();
  return () => { void client.removeChannel(channel); };
}
