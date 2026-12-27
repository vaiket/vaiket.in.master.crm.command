import type { CustomerDetail } from "./customer360";

export type ScorePolicy = {
  version: string;
  contacted: number;
  interested: number;
  qualified: number;
  completedConversation: number;
  customerReply: number;
  openFollowUp: number;
  statedNearTermTimeline: number;
  staleTimeline: number;
  recordedObjection: number;
  recentEngagement: number;
  currentEngagement: number;
  staleEngagement: number;
};

export const SCORE_POLICY: ScorePolicy = {
  version: "crm-heuristic-v2.0",
  contacted: 8,
  interested: 18,
  qualified: 30,
  completedConversation: 18,
  customerReply: 14,
  openFollowUp: 5,
  statedNearTermTimeline: 10,
  staleTimeline: -5,
  recordedObjection: -10,
  recentEngagement: 10,
  currentEngagement: 5,
  staleEngagement: -8,
};

export type ScoreSource = { type: "lead" | "call" | "message" | "follow_up"; id: string; at: string };
export type ScoreFactor = { key: string; label: string; points: number; reason: string; source: ScoreSource };
export type LeadScore = {
  score: number | null;
  factors: ScoreFactor[];
  version: string;
  evidenceLevel: "none" | "low" | "medium" | "high";
  calculatedAt: string;
};

function metadataString(detail: CustomerDetail, key: string): string | null {
  const value = detail.lead.metadata;
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const field = value[key];
  return typeof field === "string" && field.trim() ? field.trim() : null;
}

function source(type: ScoreSource["type"], id: string, at: string): ScoreSource {
  return { type, id, at };
}

export function calculateLeadScore(detail: CustomerDetail, at = new Date(), policy = SCORE_POLICY): LeadScore {
  const factors: ScoreFactor[] = [];
  const leadSource = source("lead", detail.lead.id, detail.lead.updated_at);
  const result = (score: number | null): LeadScore => ({
    score, factors, version: policy.version,
    evidenceLevel: factors.length === 0 ? "none" : factors.length === 1 ? "low" : factors.length < 4 ? "medium" : "high",
    calculatedAt: at.toISOString(),
  });

  if (detail.lead.status === "converted") {
    factors.push({ key: "converted", label: "Converted", points: 100, reason: "Current CRM pipeline status is converted.", source: leadSource });
    return result(100);
  }
  if (detail.lead.status === "unqualified") {
    factors.push({ key: "unqualified", label: "Unqualified", points: 0, reason: "Current CRM pipeline status is unqualified.", source: leadSource });
    return result(0);
  }

  const pipelinePoints = detail.lead.status === "qualified" ? policy.qualified
    : detail.lead.status === "interested" ? policy.interested
    : detail.lead.status === "contacted" ? policy.contacted : 0;
  if (pipelinePoints) factors.push({ key: "pipeline", label: "Pipeline progress", points: pipelinePoints,
    reason: `Current CRM status: ${detail.lead.status}.`, source: leadSource });

  const completedCall = detail.calls.filter(call => Number(call.duration_seconds) >= 60)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
  if (completedCall) factors.push({ key: "conversation", label: "Meaningful call", points: policy.completedConversation,
    reason: "At least one recorded call lasted 60 seconds or more.",
    source: source("call", completedCall.id, completedCall.started_at) });

  const customerMessage = detail.messages.filter(message => message.sender === "customer")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (customerMessage) factors.push({ key: "reply", label: "Customer response", points: policy.customerReply,
    reason: "A customer message is recorded in conversation history.",
    source: source("message", customerMessage.id, customerMessage.created_at) });

  const followUp = detail.followUps.find(item => !item.completed_at);
  if (followUp) factors.push({ key: "follow_up", label: "Open follow-up task", points: policy.openFollowUp,
    reason: "A staff follow-up task remains open; this does not prove a customer request.",
    source: source("follow_up", followUp.id, followUp.created_at) });

  const timeline = metadataString(detail, "purchase_timeline");
  const timelineAt = timeline ? Date.parse(timeline) : NaN;
  if (Number.isFinite(timelineAt)) {
    const daysUntil = (timelineAt - at.getTime()) / 86_400_000;
    if (daysUntil >= 0 && daysUntil <= 90) factors.push({ key: "timeline", label: "Near-term timeline",
      points: policy.statedNearTermTimeline, reason: "A dated purchase timeline is recorded in CRM metadata.", source: leadSource });
    else if (daysUntil < -30) factors.push({ key: "timeline_stale", label: "Past timeline",
      points: policy.staleTimeline, reason: "The recorded purchase timeline is over 30 days past; review it.", source: leadSource });
  }

  if (metadataString(detail, "objections")) factors.push({ key: "objection", label: "Unresolved objection",
    points: policy.recordedObjection, reason: "An objection remains in CRM metadata; its status has not been resolved.", source: leadSource });

  const latestEngagement = [completedCall?.started_at, customerMessage?.created_at]
    .map(value => value ? Date.parse(value) : NaN).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (latestEngagement !== undefined) {
    const ageDays = Math.max(0, (at.getTime() - latestEngagement) / 86_400_000);
    const evidence = customerMessage && Date.parse(customerMessage.created_at) === latestEngagement
      ? source("message", customerMessage.id, customerMessage.created_at)
      : source("call", completedCall!.id, completedCall!.started_at);
    if (ageDays <= 7) factors.push({ key: "engagement_recent", label: "Recent engagement",
      points: policy.recentEngagement, reason: "The latest meaningful interaction was within seven days.", source: evidence });
    else if (ageDays <= 30) factors.push({ key: "engagement_current", label: "Current engagement",
      points: policy.currentEngagement, reason: "The latest meaningful interaction was within 30 days.", source: evidence });
    else if (ageDays > 90) factors.push({ key: "engagement_stale", label: "Stale engagement",
      points: policy.staleEngagement, reason: "The latest meaningful interaction was over 90 days ago.", source: evidence });
  }

  if (!factors.length) return result(null);
  return result(Math.max(0, Math.min(100, factors.reduce((total, factor) => total + factor.points, 0))));
}

export type Recommendation = {
  action: string;
  objective: string;
  evidence: ScoreSource[];
  confidence: "low" | "medium";
  channel: "internal" | "call";
  contactWindow: string | null;
  eligibility: string;
  approval: "human_required";
  objections: string | null;
};

export function recommendNextAction(detail: CustomerDetail, score: LeadScore): Recommendation {
  const evidence = score.factors.map(factor => factor.source);
  const objections = metadataString(detail, "objections");
  const base = {
    evidence, confidence: (score.evidenceLevel === "high" ? "medium" : "low") as "low" | "medium",
    approval: "human_required" as const, objections,
  };
  if (!detail.eligibility?.eligible) return {
    ...base, action: "Review customer record and communication preference", objective: "Resolve missing or blocked eligibility before any outreach",
    channel: "internal", contactWindow: null,
    eligibility: detail.eligibility?.reason ?? "not_checked",
  };
  const openTask = detail.followUps.find(item => !item.completed_at);
  return {
    ...base, action: openTask ? "Prepare the scheduled follow-up for human approval" : "Propose a follow-up for human approval",
    objective: openTask ? "Address the open customer task" : "Clarify customer requirements",
    channel: "call",
    contactWindow: `${detail.lead.contact_start_local}–${detail.lead.contact_end_local} ${detail.lead.contact_timezone}`,
    eligibility: "eligible_now_recheck_before_contact",
  };
}
