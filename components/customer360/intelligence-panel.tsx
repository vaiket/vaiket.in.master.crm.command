"use client";

import React from "react";
import { FileText, Sparkles } from "lucide-react";
import type { CustomerDetail } from "../../lib/crm/customer360";
import { calculateLeadScore, recommendNextAction } from "../../lib/crm/intelligence";

const stamp = (value: string) => new Date(value).toLocaleString();

export function IntelligencePanel({ detail, onOpenCall }: {
  detail: CustomerDetail | null;
  onOpenCall: (callId: string) => void;
}) {
  const score = detail ? calculateLeadScore(detail) : null;
  const next = detail && score ? recommendNextAction(detail, score) : null;
  const latestSummary = detail?.analyses.filter(item => item.summary)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const metadata = detail?.lead.metadata;
  const objection = metadata && !Array.isArray(metadata) && typeof metadata === "object"
    && typeof metadata.objections === "string" ? metadata.objections.trim() : "";

  return <aside aria-label="Intelligence and recommendations" className="bg-panel p-5 sm:p-6 xl:border-l xl:border-line">
    <div className="flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-xl bg-accent/10 text-accent"><Sparkles size={17}/></span><div><h2 className="text-sm font-semibold">Intelligence</h2><p className="text-[11px] text-muted">Evidence, limits, and freshness</p></div></div>
    {!detail || !score || !next ? <div className="mt-8 text-center text-xs text-muted"><FileText size={24} className="mx-auto mb-3"/>Select a customer to inspect evidence.</div> : <div className="mt-6 space-y-4">
      <section className="rounded-xl border border-line bg-paper p-4" aria-label="Customer brief">
        <p className="text-[11px] uppercase tracking-wider text-muted">Customer brief</p>
        {latestSummary ? <><p className="mt-2 line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed">{latestSummary.summary}</p><p className="mt-2 text-[11px] text-muted">Legacy call analysis · source {latestSummary.call_history_id.slice(0, 8)} · {stamp(latestSummary.created_at)} · model {latestSummary.model || "unknown"} · confidence {latestSummary.confidence == null ? "not recorded" : `${Math.round(Number(latestSummary.confidence) * 100)}%`}. Verify against the transcript.</p></> : <p className="mt-2 text-xs text-muted">No source-linked AI brief is available.</p>}
        <p className="mt-3 text-[11px] text-muted">CRM record updated {stamp(detail.lead.updated_at)}. Intelligence freshness is unverified.</p>
      </section>

      <section className="rounded-xl border border-line bg-paper p-4" aria-label="Lead score">
        <p className="text-[11px] uppercase tracking-wider text-muted">Explainable lead score</p>
        <p className="mt-2 text-3xl font-semibold">{score.score ?? "—"}<span className="ml-1 text-sm font-normal text-muted">{score.score == null ? "insufficient evidence" : "/ 100"}</span></p>
        <p className="mt-2 text-xs text-muted">Heuristic {score.version} · evidence level {score.evidenceLevel}. This is not a conversion probability.</p>
        <details className="mt-3 border-t border-line pt-3"><summary className="cursor-pointer text-xs font-medium">Why this score?</summary><div className="mt-2 space-y-3">{score.factors.length ? score.factors.map(factor => <div key={factor.key} className="rounded-lg bg-panel p-3 text-xs"><div className="flex justify-between gap-2"><span className="font-medium">{factor.label}</span><span className={factor.points < 0 ? "text-danger" : "text-accent"}>{factor.points > 0 ? "+" : ""}{factor.points}</span></div><p className="mt-1 text-muted">{factor.reason}</p><p className="mt-1 text-[11px] text-muted">Source: {factor.source.type} {factor.source.id.slice(0, 8)} · {stamp(factor.source.at)}</p>{factor.source.type === "call" && <button type="button" className="mt-2 text-accent underline" onClick={() => onOpenCall(factor.source.id)}>Open call evidence</button>}</div>) : <p className="text-xs text-muted">No eligible scoring evidence is stored.</p>}</div></details>
        <p className="mt-3 text-[11px] text-muted">Score history unavailable: previous score snapshots were not persisted.</p>
      </section>

      <section className="rounded-xl border border-line bg-paper p-4" aria-label="Recommended action">
        <p className="text-[11px] uppercase tracking-wider text-muted">Recommended next action</p><p className="mt-2 text-sm font-medium">{next.action}</p>
        <p className="mt-2 text-xs text-muted">Objective: {next.objective}</p>
        <p className="mt-1 text-xs text-muted">Channel: {next.channel} · confidence {next.confidence} · human approval required</p>
        <p className="mt-1 text-xs text-muted">Eligibility: {next.eligibility.replaceAll("_", " ")}. Recheck before any communication.</p>
        {next.contactWindow && <p className="mt-1 text-xs text-muted">Suggested window: {next.contactWindow}</p>}
        {next.objections && <p className="mt-2 text-xs text-muted">Address recorded objection: {next.objections}</p>}
        <p className="mt-2 text-[11px] text-muted">Evidence: {next.evidence.length ? next.evidence.map(item => `${item.type} ${item.id.slice(0, 8)}`).join(" · ") : "none recorded"}. No action is sent automatically.</p>
      </section>

      <details className="rounded-xl border border-line bg-paper p-4"><summary className="cursor-pointer text-xs font-medium">Memory, signals, and channels</summary><p className="mt-3 text-xs text-muted">{detail.memory?.summary ? "Legacy memory exists without versioned evidence or correction history; verify before use." : "No evidence-backed customer memory is stored."}</p><p className="mt-2 text-xs text-muted">Buying signals: {score.factors.filter(item => item.points > 0 && item.key !== "pipeline").length} observed CRM signal(s). Inferred signals are not generated.</p><p className="mt-2 text-xs text-muted">Objection tracker: {objection || "No explicit objection recorded in CRM metadata."}</p><p className="mt-2 text-xs text-muted">WhatsApp and email history: unavailable until connected and recorded.</p></details>
      <div className="rounded-xl border border-dashed border-line p-4 text-xs text-muted">AI extraction status: no evidence-backed worker is configured. Usage budget: not yet enforced or visible. Conversion estimate: unavailable without calibrated outcome data.</div>
    </div>}
  </aside>;
}
