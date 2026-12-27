"use client";
import { use } from "react";
import Link from "next/link";
import { ChevronRight, Sparkles } from "lucide-react";

const titles: Record<string, string> = { contacts: "Contacts", "sales-pipeline": "Sales Pipeline",
  "follow-ups": "Follow-ups", analytics: "Analytics", integrations: "Integrations", settings: "Settings" };
export default function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = use(params);
  const title = titles[section] ?? "Workspace";
  return <main className="min-h-screen bg-paper text-ink">
    <header className="flex h-[68px] items-center border-b border-line bg-navy px-6"><Link href="/" className="flex items-center gap-2 font-semibold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-violet text-white"><Sparkles size={16}/></span>vaiket<span className="text-accent">.</span></Link><div className="ml-8 flex items-center gap-2 text-sm text-muted"><span>Workspace</span><ChevronRight size={14}/><span className="text-ink">{title}</span></div></header>
    <section className="mx-auto max-w-6xl p-8"><p className="text-xs uppercase tracking-[.16em] text-muted">Workspace / {title}</p><h1 className="mt-3 text-3xl font-semibold">{title}</h1><div className="mt-8 rounded-2xl border border-line bg-panel p-10 text-center"><p className="text-sm font-medium">This section is planned</p><p className="mt-2 text-sm text-muted">The navigation entry is a placeholder. No CRM workflow is connected here yet.</p></div></section>
  </main>;
}
