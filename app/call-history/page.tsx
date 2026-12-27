"use client";

/* eslint-disable react-hooks/exhaustive-deps */
import { useEffect, useMemo, useState } from "react";
import { Headphones, Loader2, PhoneCall, RefreshCw } from "lucide-react";
import { createClient } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";

type Call = Database["public"]["Tables"]["call_history"]["Row"];

export default function CallHistoryPage() {
  const client = useMemo(() => createClient(), []);
  const [calls, setCalls] = useState<Call[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    const { data, error: queryError } = await client.from("call_history").select("*").order("started_at", { ascending: false }).limit(100);
    if (queryError) setError(queryError.message);
    else { setCalls(data ?? []); setError(""); }
    setLoading(false);
  };

  useEffect(() => {
    void load();
    const channel = client.channel("call-history-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "call_history" }, () => void load())
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [client]);

  return <main className="min-h-screen bg-paper text-ink">
    <header className="flex h-[68px] items-center justify-between border-b border-line bg-navy px-5 sm:px-8">
      <div><p className="text-xs text-muted">Workspace / Call History</p><h1 className="mt-1 text-lg font-semibold">Call history</h1></div>
      <button onClick={() => void load()} className="flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted"><RefreshCw size={13} />Refresh</button>
    </header>
    <section className="mx-auto max-w-[1500px] p-5 sm:p-8">
      <div className="mb-6"><h2 className="text-2xl font-semibold">Recent calls</h2><p className="mt-1 text-sm text-muted">Outbound tests without a linked lead are shown as standalone calls. The list updates when call status changes.</p></div>
      {error && <div className="mb-5 rounded-lg border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-xs text-danger">{error}</div>}
      <div className="overflow-hidden rounded-2xl border border-line bg-panel">
        {loading ? <div className="flex justify-center p-12"><Loader2 className="animate-spin text-muted" size={18} /></div> : calls.length === 0 ? <div className="p-14 text-center"><PhoneCall className="mx-auto text-muted" size={25} /><p className="mt-3 text-sm font-medium">No calls yet</p></div> : <div className="divide-y divide-line">
          {calls.map((call) => <article key={call.id} className="p-5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-violet/15 text-accent"><PhoneCall size={17} /></div>
              <div className="min-w-0 flex-1"><p className="text-sm font-medium">{call.phone}</p><p className="mt-1 text-xs text-muted">{call.lead_id ? `Lead ${call.lead_id}` : "Standalone test call"} · {new Date(call.started_at).toLocaleString()}</p></div>
              <span className="rounded-md bg-white/5 px-2.5 py-1 text-xs text-muted">{call.outcome}</span>
              <span className="text-xs text-muted">{Number(call.duration_seconds) || 0}s</span>
              {call.recording_path && <span className="flex items-center gap-1.5 rounded-md bg-emerald-400/10 px-2 py-1 text-[10px] text-success"><Headphones size={12} />Recording stored</span>}
            </div>
            {call.transcript && <details className="mt-4 rounded-xl border border-line bg-paper p-3"><summary className="cursor-pointer text-xs font-medium text-accent">Transcript</summary><pre className="mt-3 whitespace-pre-wrap font-sans text-xs leading-relaxed text-muted">{call.transcript}</pre></details>}
          </article>)}
        </div>}
      </div>
    </section>
  </main>;
}
