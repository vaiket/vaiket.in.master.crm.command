"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AudioLines, CalendarClock, ChevronLeft, ChevronRight, CircleAlert, Clock3,
  FileText, Headphones, Loader2, MessageSquareText, Phone, RefreshCw,
  Search, ShieldCheck, Sparkles, UserRound, Users,
} from "lucide-react";
import { createClient } from "../../lib/supabase/client";
import {
  customerTimeline, leadScore, listCustomers, loadCustomer,
  type CustomerDetail, type CustomerListItem, type CustomerTimelineItem,
} from "../../lib/crm/customer360";

const statuses = ["all", "new", "contacted", "interested", "qualified", "converted", "unqualified"];
const date = (value: string | null | undefined) => value ? new Date(value).toLocaleString() : "Not recorded";
const titleCase = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());

type Segment = { start: number; end: number; text: string };
function transcriptSegments(value: unknown): Segment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const part = item as Record<string, unknown>;
    const start = Number(part.start ?? part.start_seconds ?? (part.start_ms == null ? NaN : Number(part.start_ms) / 1000));
    const end = Number(part.end ?? part.end_seconds ?? (part.end_ms == null ? NaN : Number(part.end_ms) / 1000));
    return typeof part.text === "string" && Number.isFinite(start) && Number.isFinite(end)
      ? [{ start, end, text: part.text }] : [];
  });
}

function crmMetadataField(value: unknown, key: string): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Not recorded";
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() ? field.trim() : "Not recorded";
}

export default function CustomersPage() {
  const client = useMemo(() => createClient(), []);
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [city, setCity] = useState("");
  const [debouncedCity, setDebouncedCity] = useState("");
  const [phoneFilter, setPhoneFilter] = useState<"all" | "has" | "missing">("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState("");
  const [audioError, setAudioError] = useState("");
  const [audioTime, setAudioTime] = useState(0);
  const [followUpTitle, setFollowUpTitle] = useState("");
  const [followUpDue, setFollowUpDue] = useState("");
  const [followUpNotice, setFollowUpNotice] = useState("");
  const [savingFollowUp, setSavingFollowUp] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => { setDebouncedSearch(search); setDebouncedCity(city); }, 300);
    return () => window.clearTimeout(timer);
  }, [search, city]);

  const refreshList = useCallback(async () => {
    setListLoading(true);
    try {
      const result = await listCustomers(client, debouncedSearch, status, page, { city: debouncedCity, phone: phoneFilter });
      setCustomers(result.items);
      setTotal(result.total);
      setSelectedId(current => current && result.items.some(item => item.id === current) ? current : result.items[0]?.id ?? null);
      setListError("");
    } catch (error) {
      setListError(error instanceof Error ? error.message : "Customer list unavailable");
    } finally { setListLoading(false); }
  }, [client, debouncedSearch, debouncedCity, phoneFilter, status, page]);

  const refreshDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetail(null);
    setActiveCallId(null);
    setAudioUrl("");
    setAudioError("");
    try {
      const result = await loadCustomer(client, id);
      if (!result) throw new Error("Customer unavailable or access denied.");
      setDetail(result);
      setDetailError("");
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Customer unavailable");
    } finally { setDetailLoading(false); }
  }, [client]);

  useEffect(() => { void refreshList(); }, [refreshList]);
  useEffect(() => { if (selectedId) void refreshDetail(selectedId); else setDetail(null); }, [selectedId, refreshDetail]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const timeline = detail ? customerTimeline(detail) : [];
  const score = detail ? leadScore(detail) : null;
  const activeCall = detail?.calls.find(call => call.id === activeCallId);
  const activeTranscript = detail?.transcripts.find(item => item.call_history_id === activeCallId);
  const activeRecording = detail?.recordings.find(item => item.call_history_id === activeCallId);
  const segments = transcriptSegments(activeTranscript?.segments);
  const totalPages = Math.max(1, Math.ceil(total / 30));

  const openRecording = async (id: string) => {
    setAudioError(""); setAudioUrl(""); setAudioTime(0);
    try {
      const response = await fetch(`/api/recordings/${id}/play`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload.url) throw new Error(payload.error ?? "Playback unavailable");
      setAudioUrl(payload.url);
    } catch (error) { setAudioError(error instanceof Error ? error.message : "Playback unavailable"); }
  };

  const saveFollowUp = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !followUpTitle.trim() || !followUpDue) return;
    setSavingFollowUp(true); setFollowUpNotice("");
    try {
      const { error } = await client.from("follow_ups").insert({
        lead_id: detail.lead.id, title: followUpTitle.trim().slice(0, 160),
        due_at: new Date(followUpDue).toISOString(),
        notes: "Human review required before any customer communication.",
      });
      if (error) throw error;
      setFollowUpTitle(""); setFollowUpDue("");
      setFollowUpNotice("Follow-up scheduled for human review. No message or call was sent.");
      await refreshDetail(detail.lead.id);
    } catch (error) { setFollowUpNotice(error instanceof Error ? error.message : "Unable to schedule follow-up"); }
    finally { setSavingFollowUp(false); }
  };

  const moveSelection = (direction: number) => {
    if (!customers.length) return;
    const index = customers.findIndex(item => item.id === selectedId);
    setSelectedId(customers[Math.max(0, Math.min(customers.length - 1, index + direction))].id);
  };

  return <main className="min-h-full bg-paper text-ink">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-panel px-5 py-5 sm:px-7">
      <div><p className="text-[11px] font-semibold uppercase tracking-[.18em] text-accent">Customer intelligence</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">Customer 360°</h1><p className="mt-1 text-xs text-muted">Evidence from CRM records. No automated outreach from this workspace.</p></div>
      <button type="button" onClick={() => { void refreshList(); if (selectedId) void refreshDetail(selectedId); }} className="inline-flex items-center gap-2 rounded-lg border border-line bg-paper px-3 py-2 text-xs font-medium text-muted hover:text-ink"><RefreshCw size={14} />Refresh</button>
    </header>

    <div className="grid min-h-[calc(100dvh-12rem)] grid-cols-1 xl:grid-cols-[260px_minmax(0,1fr)_300px] 2xl:grid-cols-[300px_minmax(0,1fr)_340px]">
      <aside aria-label="Customer list" className="border-b border-line bg-panel xl:border-b-0 xl:border-r">
        <div className="border-b border-line p-4"><label htmlFor="customer-search" className="mb-2 block text-xs font-semibold">Find a customer</label><div className="relative"><Search size={15} className="absolute left-3 top-3 text-muted"/><input ref={searchRef} id="customer-search" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder="Search by name" className="input pl-9" aria-keyshortcuts="Control+K Meta+K"/></div><div className="mt-3 flex items-center gap-2"><label htmlFor="customer-status" className="text-xs text-muted">Stage</label><select id="customer-status" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} className="input py-2 text-xs">{statuses.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></div><details className="mt-3 rounded-lg border border-line bg-paper p-3"><summary className="cursor-pointer text-xs font-medium">More filters</summary><label htmlFor="customer-city" className="mt-3 block text-[11px] text-muted">City</label><input id="customer-city" value={city} onChange={event => { setCity(event.target.value); setPage(1); }} placeholder="Filter by city" className="input mt-1 py-2 text-xs"/><label htmlFor="customer-phone-filter" className="mt-3 block text-[11px] text-muted">Phone record</label><select id="customer-phone-filter" value={phoneFilter} onChange={event => { setPhoneFilter(event.target.value as "all" | "has" | "missing"); setPage(1); }} className="input mt-1 py-2 text-xs"><option value="all">Any</option><option value="has">Phone present</option><option value="missing">Phone missing</option></select></details><p className="mt-3 text-[11px] text-muted">{total} visible customers · Ctrl K to search</p></div>
        <div className="crm-scroll max-h-[420px] overflow-y-auto xl:max-h-[calc(100dvh-21rem)]" role="listbox" aria-label="Customers" tabIndex={0} onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); moveSelection(event.key === "ArrowDown" ? 1 : -1); } }}>
          {listLoading ? <div className="flex items-center gap-2 p-6 text-xs text-muted"><Loader2 size={15} className="animate-spin"/>Loading customers…</div> : listError ? <div role="alert" className="p-5 text-xs text-danger"><CircleAlert size={17} className="mb-2"/>{listError}<button onClick={() => void refreshList()} className="mt-3 block underline">Try again</button></div> : !customers.length ? <div className="p-6 text-center text-xs text-muted"><Users size={22} className="mx-auto mb-3"/>No customers match this view.</div> : customers.map(item => <button key={item.id} type="button" role="option" aria-selected={item.id === selectedId} onClick={() => setSelectedId(item.id)} className={`w-full border-b border-line px-4 py-3 text-left transition-colors ${item.id === selectedId ? "bg-accent/10" : "hover:bg-paper"}`}><span className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-violet/10 text-xs font-semibold text-accent">{(item.name || "?").slice(0, 2).toUpperCase()}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.name || "Unnamed customer"}</span><span className="mt-0.5 block truncate text-[11px] text-muted">{item.company || item.phone || "No company or phone"}</span></span><ChevronRight size={14} className="mt-2 shrink-0 text-muted"/></span><span className="ml-12 mt-2 inline-flex rounded-full bg-paper px-2 py-0.5 text-[10px] text-muted">{titleCase(item.status)}</span></button>)}
        </div>
        <div className="flex items-center justify-between border-t border-line px-4 py-3 text-xs text-muted"><span>Page {page} of {totalPages}</span><span className="flex gap-1"><button type="button" aria-label="Previous customers" disabled={page <= 1} onClick={() => setPage(page - 1)} className="icon-button disabled:opacity-30"><ChevronLeft size={16}/></button><button type="button" aria-label="Next customers" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="icon-button disabled:opacity-30"><ChevronRight size={16}/></button></span></div>
      </aside>

      <section aria-label="Customer profile and timeline" className="min-w-0 border-b border-line xl:border-b-0">
        {detailLoading ? <div className="flex min-h-80 items-center justify-center gap-2 text-sm text-muted"><Loader2 size={18} className="animate-spin"/>Loading customer profile…</div> : detailError ? <div role="alert" className="m-6 rounded-xl border border-danger/30 bg-danger/5 p-5 text-sm text-danger">{detailError}<button onClick={() => selectedId && void refreshDetail(selectedId)} className="mt-3 block underline">Retry</button></div> : !detail ? <div className="grid min-h-80 place-items-center p-8 text-center text-sm text-muted">Select a customer to see their history.</div> : <>
          <div className="border-b border-line bg-panel p-5 sm:p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted"><UserRound size={13}/>Customer profile · {detail.lead.id.slice(0, 8)}</div><h2 className="mt-2 text-2xl font-semibold tracking-tight">{detail.lead.name}</h2><p className="mt-1 text-sm text-muted">{detail.business?.company_name || detail.lead.company || "Company not recorded"}</p></div><span className="rounded-full border border-accent/25 bg-accent/10 px-3 py-1 text-xs font-medium text-accent">{titleCase(detail.lead.status)}</span></div><div className="mt-5 flex flex-wrap gap-2 text-xs"><span className="rounded-lg border border-line bg-paper px-3 py-2"><Phone size={13} className="mr-2 inline text-accent"/>{detail.lead.phone || "Phone not recorded"}</span><span className="rounded-lg border border-line bg-paper px-3 py-2">{detail.lead.email || "Email not recorded"}</span><span className="rounded-lg border border-line bg-paper px-3 py-2">{detail.business?.city || detail.lead.city || "Location not recorded"}</span></div></div>
          <div className="space-y-5 p-5 sm:p-7">
            <div className={`rounded-xl border p-4 ${detail.eligibility?.eligible ? "border-success/25 bg-success/5" : "border-warning/25 bg-warning/5"}`}><div className="flex items-center gap-2 text-sm font-medium"><ShieldCheck size={17}/>{detail.eligibility?.eligible ? "Call eligibility: currently allowed" : "Call eligibility: blocked or unverified"}</div><p className="mt-1 text-xs text-muted">{detail.eligibility ? titleCase(detail.eligibility.reason) : "No callable phone or eligibility result"}. The database rechecks eligibility at call admission; this view does not initiate calls.</p></div>
            <div className="grid gap-3 sm:grid-cols-3"><MiniStat label="Interactions" value={timeline.length} icon={<MessageSquareText size={16}/>}/><MiniStat label="Calls" value={detail.calls.length} icon={<Phone size={16}/>}/><MiniStat label="Open follow-ups" value={detail.followUps.filter(item => !item.completed_at).length} icon={<CalendarClock size={16}/>}/></div>
            <div className="rounded-xl border border-line bg-panel p-5"><h3 className="text-sm font-semibold">Customer context</h3><p className="mt-1 text-xs text-muted">Recorded CRM fields only; missing values remain unknown.</p><div className="mt-4 grid gap-4 text-xs sm:grid-cols-2"><Fact label="Requirements or notes" value={detail.lead.notes || detail.business?.notes || "Not recorded"}/><Fact label="Budget" value={crmMetadataField(detail.lead.metadata, "budget")}/><Fact label="Preferences" value={crmMetadataField(detail.lead.metadata, "preferences")}/><Fact label="Objections" value={crmMetadataField(detail.lead.metadata, "objections")}/><Fact label="Category" value={detail.business?.category || detail.lead.category || "Not recorded"}/><Fact label="Contacts" value={detail.contacts.length ? detail.contacts.map(item => `${item.display_name} (${item.contact_role})`).join(", ") : "No linked contacts"}/><Fact label="Phone preferences" value={detail.phones.length ? detail.phones.map(item => `${item.phone_normalized}: ${item.do_not_contact ? "do not contact" : item.consented_to_call ? "consent recorded" : "consent not recorded"}`).join(" · ") : "No linked business phones"}/></div>{detail.duplicateCandidates.length > 0 && <p className="mt-4 rounded-lg bg-warning/10 p-3 text-xs text-warning">{detail.duplicateCandidates.length} duplicate identity candidate(s) await human review. No records were merged.</p>}</div>
            <div className="rounded-xl border border-line bg-panel p-5"><div className="flex items-center justify-between gap-3"><div><h3 className="text-sm font-semibold">Interaction timeline</h3><p className="mt-1 text-xs text-muted">Chronological CRM events. Showing the latest {timeline.length} loaded events.</p></div><Clock3 size={17} className="text-muted"/></div>{timeline.length ? <div className="mt-5 space-y-0">{timeline.map(item => <TimelineEntry key={item.id} item={item} onCall={() => { setActiveCallId(item.callId ?? null); setAudioUrl(""); setAudioError(""); }}/>)}</div> : <div className="mt-5 rounded-lg border border-dashed border-line p-7 text-center text-xs text-muted">No interaction history has been recorded for this customer.</div>}</div>
            {activeCall && <div className="rounded-xl border border-line bg-panel p-5"><div className="flex items-center gap-2"><Headphones size={17} className="text-accent"/><h3 className="text-sm font-semibold">Call evidence</h3></div><p className="mt-2 text-xs text-muted">{date(activeCall.started_at)} · {activeCall.outcome} · {activeCall.duration_seconds}s</p><div className="mt-4">{activeRecording?.status === "ready" ? <button type="button" onClick={() => void openRecording(activeRecording.id)} className="rounded-lg border border-line bg-paper px-3 py-2 text-xs font-medium hover:border-accent"><AudioLines size={14} className="mr-2 inline"/>Load recording</button> : <p className="text-xs text-muted">Recording unavailable or still processing.</p>}{audioError && <p role="alert" className="mt-2 text-xs text-danger">{audioError}</p>}{audioUrl && <audio controls src={audioUrl} onTimeUpdate={event => setAudioTime(event.currentTarget.currentTime)} className="mt-3 w-full" aria-label="Customer call recording"/>}</div><div className="mt-5 border-t border-line pt-4"><h4 className="text-xs font-semibold">Transcript</h4>{segments.length ? <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">{segments.map((segment, index) => <p key={`${index}-${segment.start}`} className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${audioUrl && audioTime >= segment.start && audioTime < segment.end ? "bg-accent/15 text-ink" : "bg-paper text-muted"}`}><span className="mr-2 font-mono text-[10px]">{segment.start.toFixed(1)}s</span>{segment.text}</p>)}</div> : <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-muted">{activeTranscript?.transcript || activeCall.transcript || "No transcript recorded."}</p>}</div></div>}
            <div className="rounded-xl border border-line bg-panel p-5"><div className="flex items-center gap-2"><CalendarClock size={17} className="text-accent"/><h3 className="text-sm font-semibold">Schedule human follow-up</h3></div><p className="mt-1 text-xs text-muted">Creates a task only. A person must review eligibility before contacting the customer.</p><form onSubmit={event => void saveFollowUp(event)} className="mt-4 grid gap-3 sm:grid-cols-[1fr_190px_auto]"><label className="text-xs"><span className="mb-1 block text-muted">Task</span><input required maxLength={160} value={followUpTitle} onChange={event => setFollowUpTitle(event.target.value)} placeholder="Review customer needs" className="input"/></label><label className="text-xs"><span className="mb-1 block text-muted">Due</span><input required type="datetime-local" value={followUpDue} onChange={event => setFollowUpDue(event.target.value)} className="input"/></label><button disabled={savingFollowUp} className="self-end rounded-lg bg-accent px-4 py-3 text-xs font-medium text-onaccent disabled:opacity-50">{savingFollowUp ? "Saving…" : "Schedule"}</button></form>{followUpNotice && <p role="status" className="mt-3 text-xs text-muted">{followUpNotice}</p>}</div>
          </div>
        </>}
      </section>

      <aside aria-label="Intelligence and recommendations" className="bg-panel p-5 sm:p-6 xl:border-l xl:border-line"><div className="flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-xl bg-accent/10 text-accent"><Sparkles size={17}/></span><div><h2 className="text-sm font-semibold">Intelligence</h2><p className="text-[11px] text-muted">Sources and uncertainty shown</p></div></div>{detail ? <div className="mt-6 space-y-5"><div className="rounded-xl border border-line bg-paper p-4"><p className="text-[11px] uppercase tracking-wider text-muted">Transparent lead score</p><p className="mt-2 text-3xl font-semibold">{score?.score ?? "—"}<span className="ml-1 text-sm font-normal text-muted">{score?.score == null ? "insufficient evidence" : "/ 100"}</span></p><p className="mt-2 text-xs text-muted">Deterministic CRM signal score; not a conversion probability.</p>{score?.factors.map(factor => <div key={factor.label} className="mt-3 border-t border-line pt-3 text-xs"><div className="flex justify-between"><span className="font-medium">{factor.label}</span><span className="text-accent">+{factor.points}</span></div><p className="mt-1 text-muted">{factor.evidence}</p></div>)}</div><div className="rounded-xl border border-line bg-paper p-4"><p className="text-[11px] uppercase tracking-wider text-muted">Conversion estimate</p><p className="mt-2 text-sm font-medium">Unavailable</p><p className="mt-1 text-xs text-muted">No calibrated outcome model or confidence interval is deployed.</p></div><div className="rounded-xl border border-line bg-paper p-4"><p className="text-[11px] uppercase tracking-wider text-muted">Prior AI summaries</p>{detail.analyses.filter(item => item.summary).length ? detail.analyses.filter(item => item.summary).slice(0, 3).map(item => <details key={item.id} className="mt-3 border-t border-line pt-3"><summary className="cursor-pointer text-xs font-medium">Call {item.call_history_id.slice(0, 8)} · {date(item.created_at)}</summary><p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed">{item.summary}</p><p className="mt-2 text-[11px] text-muted">Source: call {item.call_history_id} · Model: {item.model || "unknown"} · Confidence: {item.confidence == null ? "unavailable" : `${Math.round(Number(item.confidence) * 100)}%`}. Legacy analysis; review against transcript.</p></details>) : <p className="mt-2 text-xs text-muted">No AI summary with source evidence is stored.</p>}</div><div className="rounded-xl border border-line bg-paper p-4"><p className="text-[11px] uppercase tracking-wider text-muted">Next best action</p><p className="mt-2 text-sm font-medium">Review customer history</p><p className="mt-1 text-xs text-muted">Schedule a human follow-up if needed. Eligibility must be checked again when communication is attempted.</p></div><div className="rounded-xl border border-line bg-paper p-4"><p className="text-[11px] uppercase tracking-wider text-muted">Memory and channels</p><p className="mt-2 text-xs text-muted">{detail.memory?.summary ? "Legacy memory exists without versioned evidence; verify before relying on it." : "No customer memory recorded."}</p><p className="mt-3 text-xs text-muted">WhatsApp and email history are unavailable until those channels are connected and recorded.</p></div></div> : <div className="mt-8 text-center text-xs text-muted"><FileText size={24} className="mx-auto mb-3"/>Select a customer to inspect evidence.</div>}</aside>
    </div>
  </main>;
}

function MiniStat({ label, value, icon }: { label: string; value: number; icon: ReactNode }) {
  return <div className="rounded-xl border border-line bg-panel p-4"><div className="flex items-center justify-between text-xs text-muted"><span>{label}</span>{icon}</div><p className="mt-2 text-xl font-semibold">{value}</p></div>;
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div><p className="text-[11px] uppercase tracking-wider text-muted">{label}</p><p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed">{value}</p></div>;
}

function TimelineEntry({ item, onCall }: { item: CustomerTimelineItem; onCall: () => void }) {
  const icon = item.kind === "call" ? <Phone size={14}/> : item.kind === "message" ? <MessageSquareText size={14}/> : item.kind === "follow_up" ? <CalendarClock size={14}/> : <FileText size={14}/>;
  return <div className="flex gap-3"><div className="flex flex-col items-center"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-paper text-accent">{icon}</span><span className="min-h-4 w-px flex-1 bg-line"/></div><div className="min-w-0 flex-1 pb-5"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold">{titleCase(item.title)}</p><time className="text-[11px] text-muted">{date(item.at)}</time></div><p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">{item.detail}</p>{item.callId && <button type="button" onClick={onCall} className="mt-2 text-xs font-medium text-accent hover:underline">Open call evidence</button>}</div></div>;
}
