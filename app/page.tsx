"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Bot, BriefcaseBusiness, CalendarClock, CheckCircle2, ChevronRight, FileText, LayoutDashboard, ListFilter, Loader2, Menu, MessageCircle, Phone, Plus, Settings2, ShieldCheck, Sparkles, Users, X } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, Button } from "../components/ui";
import { ThemeSwitch } from "../components/theme-switch";
import { createClient } from "../lib/supabase/client";
import type { Database } from "../lib/supabase/database.types";

type Lead = Database["public"]["Tables"]["leads"]["Row"];
type Call = Database["public"]["Tables"]["call_history"]["Row"];
type FollowUp = Database["public"]["Tables"]["follow_ups"]["Row"];
type Stats = { totalLeads: number; todayCalls: number; connectedCalls: number; interestedLeads: number; conversions: number; pendingFollowUps: number; consentedLeads: number; dncLeads: number };

const menu = [
  ["Dashboard", "/", LayoutDashboard], ["Leads", "/leads", Users], ["Contacts", "/contacts", Users], ["Sales Pipeline", "/sales-pipeline", BriefcaseBusiness],
  ["AI Agents", "/ai-agents", Bot], ["Live Calling", "/live-calling", Phone], ["Calling Queue", "/calling-queue", Phone], ["Campaigns", "/campaigns", Activity],
  ["Verification Centre", "/verification-centre", ShieldCheck], ["Smart Lists", "/smart-lists", ListFilter], ["Call History", "/call-history", FileText], ["Recordings", "/recordings", FileText],
  ["WhatsApp", "/whatsapp", MessageCircle], ["Follow-ups", "/follow-ups", CalendarClock], ["Knowledge Base", "/knowledge-base", FileText], ["Analytics", "/analytics", Activity],
  ["Integrations", "/integrations", Settings2], ["Settings", "/settings", Settings2],
] as const;

export default function Home() {
  const pathname = usePathname();
  const client = useMemo(() => createClient(), []);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [userName, setUserName] = useState("there");
  const [stats, setStats] = useState<Stats | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [user, total, recentLeads, interested, conversions, todayCalls, connected, pending, recentCalls, upcoming, consented, dnc] = await Promise.all([
      client.auth.getUser(),
      client.from("leads").select("id", { count: "exact", head: true }),
      client.from("leads").select("*").order("created_at", { ascending: false }).limit(6),
      client.from("leads").select("id", { count: "exact", head: true }).eq("status", "interested"),
      client.from("leads").select("id", { count: "exact", head: true }).eq("status", "converted"),
      client.from("call_history").select("id", { count: "exact", head: true }).gte("started_at", startOfDay.toISOString()),
      client.from("call_history").select("id", { count: "exact", head: true }).gte("started_at", startOfDay.toISOString()).in("outcome", ["completed", "answered", "in-progress"]).gt("duration_seconds", 0),
      client.from("follow_ups").select("id", { count: "exact", head: true }).is("completed_at", null),
      client.from("call_history").select("*").order("started_at", { ascending: false }).limit(8),
      client.from("follow_ups").select("*").is("completed_at", null).order("due_at").limit(4),
      client.from("leads").select("id", { count: "exact", head: true }).eq("consented_to_call", true).eq("do_not_contact", false),
      client.from("leads").select("id", { count: "exact", head: true }).eq("do_not_contact", true),
    ]);
    const firstError = [total, recentLeads, interested, conversions, todayCalls, connected, pending, recentCalls, upcoming, consented, dnc].find((result) => result.error)?.error;
    if (firstError) {
      setError(firstError.message);
      setStats(null);
    } else {
      setError("");
      setStats({ totalLeads: total.count ?? 0, todayCalls: todayCalls.count ?? 0, connectedCalls: connected.count ?? 0, interestedLeads: interested.count ?? 0, conversions: conversions.count ?? 0, pendingFollowUps: pending.count ?? 0, consentedLeads: consented.count ?? 0, dncLeads: dnc.count ?? 0 });
      setLeads(recentLeads.data ?? []); setCalls(recentCalls.data ?? []); setFollowUps(upcoming.data ?? []);
    }
    const name = user.data.user?.user_metadata?.full_name || user.data.user?.email?.split("@")[0];
    if (name) setUserName(name);
    setLoading(false);
  }, [client]);

  useEffect(() => {
    try { setCollapsed(window.localStorage.getItem("vaiket-sidebar-collapsed") === "true"); } catch { /* sidebar remains usable */ }
  }, []);

  useEffect(() => {
    void load();
    const channel = client.channel("dashboard-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "leads" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "call_history" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "follow_ups" }, () => void load())
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [client, load]);

  return <main className="flex h-[100dvh] w-full overflow-hidden bg-paper text-ink">
    {mobile && <button type="button" className="fixed inset-0 z-20 bg-black/55 lg:hidden" aria-label="Close navigation" onClick={() => setMobile(false)} />}
    <aside aria-label="Primary navigation" className={`${mobile ? "translate-x-0" : "-translate-x-full"} fixed inset-y-0 left-0 z-30 flex h-[100dvh] w-[248px] shrink-0 flex-col border-r border-line bg-navy p-3 transition-[transform,width] duration-200 lg:relative lg:inset-auto lg:h-full lg:translate-x-0 ${collapsed ? "lg:w-16" : "lg:w-[248px]"}`}>
      <div className={`mb-4 flex items-center ${collapsed ? "justify-between lg:justify-center" : "justify-between"}`}><div className="flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-xl bg-violet text-white"><Sparkles size={17} /></span><span className={collapsed ? "text-lg font-semibold lg:hidden" : "text-lg font-semibold"}>vaiket<span className="text-accent">.</span></span></div><button onClick={() => setMobile(false)} className="lg:hidden"><X size={18} /></button></div>
      <nav aria-label="Dashboard navigation" className="crm-scroll min-h-0 flex-1 space-y-1 overflow-x-hidden overflow-y-auto overscroll-contain">{menu.map(([label, href, Icon]) => <Link href={href} key={label} aria-label={label} aria-current={pathname === href ? "page" : undefined} title={collapsed ? label : undefined} className={`flex min-h-9 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] ${pathname === href ? "bg-accent/10 font-medium text-accent" : "text-muted hover:bg-paper hover:text-ink"} ${collapsed ? "lg:justify-center lg:px-0" : ""}`}><Icon size={17} strokeWidth={1.9} className="shrink-0" />{!collapsed && <span className="truncate">{label}</span>}</Link>)}</nav>
      <div className="shrink-0 border-t border-line"><button onClick={() => setCollapsed((value) => { const next = !value; try { window.localStorage.setItem("vaiket-sidebar-collapsed", String(next)); } catch { /* sidebar remains usable */ } return next; })} className="mt-2 hidden min-h-9 w-full items-center justify-center rounded-lg text-xs text-muted hover:bg-paper hover:text-ink lg:flex" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : undefined}>{collapsed ? <ChevronRight size={17} /> : <><Menu size={16} className="mr-2" />Collapse sidebar</>}</button><div className="mt-2 flex items-center gap-2 px-2 text-[10px] text-muted"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{!collapsed && "Realtime enabled"}</div></div>
    </aside>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col"><header className="flex h-16 shrink-0 items-center border-b border-line bg-panel px-5 sm:px-8"><button onClick={() => setMobile(true)} className="icon-button mr-3 lg:hidden" aria-label="Open navigation"><Menu size={19} /></button><span className="text-sm font-medium">Dashboard</span><div className="ml-auto flex items-center gap-2"><ThemeSwitch /><Link href="/settings" className="grid h-8 w-8 place-items-center rounded-full border border-line bg-paper text-xs font-semibold text-accent" aria-label="Account and settings" title="Account and settings">{userName.slice(0, 2).toUpperCase()}</Link></div></header>
      <div className="crm-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"><section className="mx-auto max-w-[1600px] p-5 sm:p-8"><div className="mb-7 flex flex-wrap items-end justify-between gap-4"><div><div className="mb-3 flex gap-2 text-xs text-muted"><span>Workspace</span><span>/</span><span className="text-ink">Dashboard</span></div><h1 className="text-3xl font-semibold tracking-tight">Good morning, {userName}</h1><p className="mt-2 text-sm text-muted">Live customer operations from your Supabase workspace.</p></div><Link href="/leads"><Button className="bg-accent text-onaccent"><Plus size={16} />Add lead</Button></Link></div>
        {error && <div className="mb-5 rounded-lg border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-xs leading-5 text-danger"><b>Supabase schema unavailable.</b> {error}<p className="mt-1 text-danger/80">Apply the migrations in the Supabase SQL Editor, then refresh this page.</p></div>}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6"><Metric label="Total leads" value={stats?.totalLeads} icon={Users} /><Metric label="Today&apos;s calls" value={stats?.todayCalls} icon={Phone} /><Metric label="Connected calls" value={stats?.connectedCalls} icon={Activity} /><Metric label="Interested leads" value={stats?.interestedLeads} icon={Sparkles} /><Metric label="Conversions" value={stats?.conversions} icon={CheckCircle2} /><Metric label="Pending follow-ups" value={stats?.pendingFollowUps} icon={CalendarClock} /></div>
        <div className="mt-6 grid gap-6 xl:grid-cols-[1.4fr_1fr]"><Card className="border-line bg-panel p-5"><div className="mb-5"><p className="text-sm font-medium">Calling analytics</p><p className="mt-1 text-xs text-muted">Recent call duration from Supabase</p></div><div className="h-64">{loading ? <Loading /> : calls.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={calls.slice().reverse().map((call) => ({ day: new Date(call.started_at).toLocaleDateString(undefined, { weekday: "short" }), duration: call.duration_seconds }))}><CartesianGrid stroke="var(--chart-grid)" vertical={false} /><XAxis dataKey="day" tick={{ fill: "var(--chart-tick)", fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis hide /><Tooltip contentStyle={{ background: "var(--chart-tooltip)", border: "1px solid var(--chart-grid)", color: "rgb(var(--ink))", borderRadius: 8 }} /><Bar dataKey="duration" fill="rgb(var(--accent))" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer> : <Empty text="No call history yet" />}</div></Card><Card className="border-line bg-panel p-5"><p className="text-sm font-medium">Queue readiness</p><p className="mt-1 text-xs text-muted">Consent-safe calling overview</p><div className="mt-6 space-y-4"><Progress label="Call-consented leads" value={stats?.consentedLeads ?? 0} total={stats?.totalLeads ?? 0} /><Progress label="Do-not-contact filtered" value={stats?.dncLeads ?? 0} total={stats?.totalLeads ?? 0} /><Progress label="Follow-ups pending" value={stats?.pendingFollowUps ?? 0} total={Math.max(stats?.totalLeads ?? 0, 1)} /></div><p className="mt-5 text-[10px] text-muted">Vobiz manual calling requires recorded consent and enabled server configuration. Asterisk and cellular audio injection are unverified.</p></Card></div>
        <div className="mt-6 grid gap-6 xl:grid-cols-[1.1fr_1.1fr_.8fr]"><DataCard title="Recent leads" subtitle="Latest Supabase records">{leads.map((lead) => <div key={lead.id} className="flex items-center gap-3 border-b border-line py-3 last:border-0"><span className="grid h-8 w-8 place-items-center rounded-full bg-violet/20 text-[10px] font-semibold text-accent">{lead.name.split(" ").map((part) => part[0]).join("").slice(0, 2)}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{lead.name}</p><p className="truncate text-xs text-muted">{lead.company}</p></div><span className="rounded bg-violet/15 px-2 py-1 text-[10px] text-accent">{lead.status}</span></div>)}</DataCard><DataCard title="Recent calls" subtitle="Call history">{calls.slice(0, 5).map((call) => <div key={call.id} className="flex items-center gap-3 border-b border-line py-3 last:border-0"><span className="grid h-8 w-8 place-items-center rounded-full bg-emerald-400/10 text-success"><Phone size={14} /></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{call.outcome}</p><p className="text-xs text-muted">{Math.round(call.duration_seconds / 60)} min · {new Date(call.started_at).toLocaleString()}</p></div></div>)}</DataCard><DataCard title="Follow-ups" subtitle="Open tasks">{followUps.map((followUp) => <div key={followUp.id} className="rounded-lg border border-line bg-paper p-3"><p className="text-xs font-medium">{followUp.title}</p><p className="mt-1 text-[10px] text-muted">{new Date(followUp.due_at).toLocaleString()}</p></div>)}</DataCard></div>
      </section></div></div></main>;
}

function Metric({ label, value, icon: Icon }: { label: string; value?: number; icon: typeof Users }) { return <Card className="border-line bg-panel p-4"><div className="flex items-start justify-between"><div><p className="text-xs text-muted">{label}</p><p className="mt-2 text-2xl font-semibold tabular-nums">{value === undefined ? "—" : value}</p></div><span className="grid h-9 w-9 place-items-center rounded-lg bg-violet/15 text-accent"><Icon size={17} /></span></div><p className="mt-3 text-[10px] text-muted">Live Supabase data</p></Card>; }
function DataCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) { return <Card className="border-line bg-panel p-5"><div className="mb-3"><p className="text-sm font-medium">{title}</p><p className="mt-1 text-xs text-muted">{subtitle}</p></div>{children || <Empty text="No records yet" />}</Card>; }
function Loading() { return <div className="grid h-full place-items-center text-muted"><Loader2 className="animate-spin" size={18} /></div>; }
function Empty({ text }: { text: string }) { return <div className="grid min-h-28 place-items-center text-xs text-muted">{text}</div>; }
function Progress({ label, value, total }: { label: string; value: number; total: number }) { const pct = total ? Math.min(100, Math.round(value / total * 100)) : 0; return <div><div className="mb-1 flex justify-between text-xs"><span>{label}</span><span className="text-muted">{value}</span></div><div className="h-2 rounded-full bg-line"><div className="h-2 rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} /></div></div>; }
