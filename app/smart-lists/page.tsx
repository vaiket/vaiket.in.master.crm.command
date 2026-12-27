"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ListFilter, RefreshCw, Save, Target } from "lucide-react";
import { Button, Card } from "../../components/ui";
import { createClient } from "../../lib/supabase/client";

const presets = [
  { key: "fresh", label: "Fresh leads", rule: "Created in the last 7 days" },
  { key: "verification_pending", label: "Verification pending", rule: "Business is unverified" },
  { key: "ready_to_call", label: "Ready to call now", rule: "Current consent, contact time and retry policy" },
  { key: "hot", label: "Hot leads", rule: "Interested or qualified" },
  { key: "followups", label: "Follow-ups", rule: "Open follow-up due" },
  { key: "retries", label: "Retries", rule: "Retry scheduled" },
  { key: "inactive", label: "Inactive leads", rule: "No activity for configured days" },
  { key: "invalid", label: "Invalid numbers", rule: "No usable E.164 phone" },
  { key: "dnc", label: "Do not contact", rule: "DNC flag enabled" },
] as const;
type SavedList = { id: string; name: string; inactivity_days: number; retry_limit: number; cooldown_hours: number };

export default function SmartLists() {
  const client = useMemo(() => createClient(), []);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [saved, setSaved] = useState<SavedList[]>([]);
  const [days, setDays] = useState(30);
  const [retry, setRetry] = useState(3);
  const [cooldown, setCooldown] = useState(24);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([
      client.rpc("crm_smart_list_counts", { p_inactive_days: days }),
      client.from("smart_lists").select("id,name,inactivity_days,retry_limit,cooldown_hours").eq("active", true).order("created_at", { ascending: false }),
    ]);
    if (a.error || b.error) { setError(a.error?.message ?? b.error?.message ?? "Unable to load lists"); return; }
    setCounts(a.data as Record<string, number>); setSaved((b.data ?? []) as SavedList[]); setError("");
  }, [client, days]);
  useEffect(() => { void load(); const channel = client.channel("smart-lists")
    .on("postgres_changes", { event: "*", schema: "public", table: "leads" }, () => void load())
    .on("postgres_changes", { event: "*", schema: "public", table: "call_history" }, () => void load()).subscribe();
    return () => { void client.removeChannel(channel); };
  }, [client, load]);
  const save = async () => {
    const { error: saveError } = await client.from("smart_lists").insert({ name: "Inactivity and retry policy", list_type: "custom",
      filters: { fresh_days: 7, requires_consent: true }, inactivity_days: days, retry_limit: retry, cooldown_hours: cooldown });
    if (saveError) setError(saveError.message); else await load();
  };
  return <main className="min-h-screen bg-paper text-ink">
    <header className="border-b border-line bg-navy px-5 py-6 sm:px-8"><p className="text-xs text-muted">Workspace / Smart Lists</p><h1 className="mt-1 text-2xl font-semibold">Smart calling lists</h1><p className="mt-2 text-sm text-muted">Counts use the same server eligibility decision as manual call admission.</p></header>
    <section className="mx-auto max-w-[1500px] p-5 sm:p-8">
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]"><div className="grid gap-3 sm:grid-cols-3">
        {presets.map((preset) => <Card key={preset.key} className="border-line bg-panel p-4"><div className="flex items-start justify-between"><ListFilter size={16} className="text-accent"/><span className="text-2xl font-semibold">{counts[preset.key] ?? "—"}</span></div><p className="mt-4 text-sm font-medium">{preset.label}</p><p className="mt-1 text-xs text-muted">{preset.rule}</p></Card>)}
      </div><Card className="border-line bg-panel p-5"><p className="text-xs font-semibold uppercase tracking-wider text-muted">Policy controls</p>
        <label className="mt-5 block text-xs">Inactivity days<input type="number" min={1} value={days} onChange={(event) => setDays(Number(event.target.value))} className="input mt-1"/></label>
        <label className="mt-4 block text-xs">Retry limit<input type="number" min={0} value={retry} onChange={(event) => setRetry(Number(event.target.value))} className="input mt-1"/></label>
        <label className="mt-4 block text-xs">Cooldown hours<input type="number" min={0} value={cooldown} onChange={(event) => setCooldown(Number(event.target.value))} className="input mt-1"/></label>
        <Button onClick={() => void save()} className="mt-5 w-full bg-accent text-onaccent"><Save size={15}/>Save policy</Button>
        <p className="mt-3 text-xs text-muted">Saved policies are configuration records. Queue admission applies the current database eligibility rules.</p>
      </Card></div>
      <Card className="mt-6 border-line bg-panel p-5"><div className="flex items-center justify-between"><div><p className="text-sm font-medium">Saved dynamic policies</p><p className="mt-1 text-xs text-muted">Persisted policy settings.</p></div><RefreshCw size={16} className="text-muted"/></div>
        <div className="mt-4 space-y-2">{saved.map((item) => <div key={item.id} className="flex items-center gap-3 rounded-lg border border-line bg-paper p-3 text-xs"><Target size={15} className="text-accent"/><span className="flex-1">{item.name}</span><span>{item.inactivity_days}d inactivity · {item.retry_limit} retries · {item.cooldown_hours}h cooldown</span></div>)}{!saved.length && <p className="py-8 text-center text-sm text-muted">No saved policies yet.</p>}</div>
        {error && <p className="mt-4 text-xs text-danger">{error}</p>}
      </Card>
    </section>
  </main>;
}
