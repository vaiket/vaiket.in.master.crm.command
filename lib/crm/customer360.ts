import type { Database } from "../supabase/database.types";
import { createClient } from "../supabase/client";

type Row<Name extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][Name]["Row"];
type Client = ReturnType<typeof createClient>;

export type CustomerListItem = Pick<Row<"leads">, "id" | "name" | "company" | "phone" | "status" | "updated_at" | "business_id">;
export type CustomerTimelineItem = {
  id: string;
  at: string;
  kind: "call" | "message" | "follow_up" | "activity";
  title: string;
  detail: string;
  callId?: string;
};
export type CustomerDetail = {
  lead: Row<"leads">;
  business: Row<"business_profiles"> | null;
  phones: Row<"business_phone_numbers">[];
  contacts: Row<"customer_contacts">[];
  duplicateCandidates: Row<"identity_merge_candidates">[];
  calls: Row<"call_history">[];
  recordings: Row<"recordings">[];
  transcripts: Row<"call_transcripts">[];
  analyses: Row<"call_ai_analysis">[];
  conversations: Row<"conversations">[];
  messages: Row<"conversation_messages">[];
  followUps: Row<"follow_ups">[];
  memory: Row<"customer_memory"> | null;
  activity: Row<"lead_activity_events">[];
  eligibility: { eligible: boolean; reason: string } | null;
};

function checked<T>(result: { data: T | null; error: { message: string } | null }, label: string): T {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  return result.data as T;
}

export async function listCustomers(client: Client, search: string, status: string, page: number,
  filters: { city?: string; phone?: "all" | "has" | "missing" } = {}) {
  const safePage = Math.max(1, Math.min(page, 10000));
  const pageSize = 30;
  let query = client.from("leads")
    .select("id,name,company,phone,status,updated_at,business_id", { count: "exact" })
    .order("updated_at", { ascending: false })
    .range((safePage - 1) * pageSize, safePage * pageSize - 1);
  if (search.trim()) query = query.ilike("name", `%${search.trim().slice(0, 80)}%`);
  if (status !== "all") query = query.eq("status", status);
  if (filters.city?.trim()) query = query.ilike("city", `%${filters.city.trim().slice(0, 60)}%`);
  if (filters.phone === "has") query = query.not("phone", "is", null).neq("phone", "");
  if (filters.phone === "missing") query = query.or("phone.is.null,phone.eq.");
  const result = await query;
  return { items: checked(result, "Customers") as CustomerListItem[], total: result.count ?? 0, pageSize };
}

export async function loadCustomer(client: Client, leadId: string): Promise<CustomerDetail | null> {
  const leadResult = await client.from("leads").select("*").eq("id", leadId).maybeSingle();
  const lead = checked(leadResult, "Customer") as Row<"leads"> | null;
  if (!lead) return null;

  const [callsResult, conversationsResult, followUpsResult, memoryResult, activityResult, businessResult,
    phonesResult, contactsResult, duplicatesResult, eligibilityResult] = await Promise.all([
    client.from("call_history").select("*").eq("lead_id", leadId).order("started_at", { ascending: false }).limit(75),
    client.from("conversations").select("*").eq("lead_id", leadId).order("created_at", { ascending: false }).limit(50),
    client.from("follow_ups").select("*").eq("lead_id", leadId).order("due_at", { ascending: false }).limit(50),
    client.from("customer_memory").select("*").eq("lead_id", leadId).maybeSingle(),
    client.from("lead_activity_events").select("*").eq("lead_id", leadId).order("occurred_at", { ascending: false }).limit(50),
    lead.business_id ? client.from("business_profiles").select("*").eq("id", lead.business_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    lead.business_id ? client.from("business_phone_numbers").select("*").eq("business_id", lead.business_id).limit(50) : Promise.resolve({ data: [], error: null }),
    lead.business_id ? client.from("customer_contacts").select("*").eq("business_id", lead.business_id).is("archived_at", null).limit(50) : Promise.resolve({ data: [], error: null }),
    lead.business_id ? client.from("identity_merge_candidates").select("*").eq("target_business_id", lead.business_id).eq("status", "pending").limit(20) : Promise.resolve({ data: [], error: null }),
    lead.phone ? client.rpc("crm_call_eligibility", { p_phone: lead.phone }) : Promise.resolve({ data: null, error: null }),
  ]);

  const calls = checked(callsResult, "Calls") as Row<"call_history">[];
  const conversations = checked(conversationsResult, "Conversations") as Row<"conversations">[];
  const callIds = calls.map(call => call.id);
  const conversationIds = conversations.map(conversation => conversation.id);
  const [recordingsResult, linkedRecordingsResult, transcriptsResult, analysesResult, messagesResult] = await Promise.all([
    client.from("recordings").select("*").eq("lead_id", leadId).order("created_at", { ascending: false }).limit(75),
    callIds.length ? client.from("recordings").select("*").in("call_history_id", callIds).limit(75) : Promise.resolve({ data: [], error: null }),
    callIds.length ? client.from("call_transcripts").select("*").in("call_history_id", callIds).limit(75) : Promise.resolve({ data: [], error: null }),
    callIds.length ? client.from("call_ai_analysis").select("*").in("call_history_id", callIds).limit(75) : Promise.resolve({ data: [], error: null }),
    conversationIds.length ? client.from("conversation_messages").select("*").in("conversation_id", conversationIds).order("created_at", { ascending: false }).limit(150) : Promise.resolve({ data: [], error: null }),
  ]);

  if (eligibilityResult.error) throw new Error(`Communication eligibility: ${eligibilityResult.error.message}`);
  const eligibility = eligibilityResult.data as { eligible: boolean; reason: string } | null;
  const recordings = checked(recordingsResult, "Recordings") as Row<"recordings">[];
  const linkedRecordings = checked(linkedRecordingsResult, "Linked recordings") as Row<"recordings">[];
  return {
    lead,
    business: checked(businessResult, "Business") as Row<"business_profiles"> | null,
    phones: checked(phonesResult, "Phone numbers") as Row<"business_phone_numbers">[],
    contacts: checked(contactsResult, "Contacts") as Row<"customer_contacts">[],
    duplicateCandidates: checked(duplicatesResult, "Duplicate candidates") as Row<"identity_merge_candidates">[],
    calls,
    recordings: [...new Map([...recordings, ...linkedRecordings].map(item => [item.id, item])).values()],
    transcripts: checked(transcriptsResult, "Transcripts") as Row<"call_transcripts">[],
    analyses: checked(analysesResult, "Call analyses") as Row<"call_ai_analysis">[],
    conversations,
    messages: checked(messagesResult, "Messages") as Row<"conversation_messages">[],
    followUps: checked(followUpsResult, "Follow-ups") as Row<"follow_ups">[],
    memory: checked(memoryResult, "Customer memory") as Row<"customer_memory"> | null,
    activity: checked(activityResult, "Activity") as Row<"lead_activity_events">[],
    eligibility,
  };
}

export function customerTimeline(detail: CustomerDetail): CustomerTimelineItem[] {
  const calls: CustomerTimelineItem[] = detail.calls.map(call => ({
    id: `call-${call.id}`, at: call.started_at, kind: "call", title: "Call",
    detail: `${call.outcome || "Outcome pending"} · ${call.duration_seconds || 0}s`, callId: call.id,
  }));
  const messages: CustomerTimelineItem[] = detail.messages.map(message => ({
    id: `message-${message.id}`, at: message.created_at, kind: "message",
    title: `${message.sender} message`, detail: message.content,
  }));
  const followUps: CustomerTimelineItem[] = detail.followUps.map(item => ({
    id: `follow-up-${item.id}`, at: item.created_at, kind: "follow_up",
    title: item.completed_at ? "Follow-up completed" : "Follow-up scheduled",
    detail: `${item.title} · Due ${new Date(item.due_at).toLocaleString()}`,
  }));
  const activity: CustomerTimelineItem[] = detail.activity.map(item => ({
    id: `activity-${item.id}`, at: item.occurred_at, kind: "activity", title: item.activity_type,
    detail: item.summary || "Recorded CRM activity",
  }));
  return [...calls, ...messages, ...followUps, ...activity]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function leadScore(detail: CustomerDetail) {
  const factors: { label: string; points: number; evidence: string }[] = [];
  if (detail.lead.status === "converted") {
    return { score: 100 as number | null, factors: [{ label: "Conversion recorded", points: 100, evidence: "Lead status: converted" }] };
  }
  if (detail.lead.status === "unqualified") {
    return { score: 0 as number | null, factors: [{ label: "Unqualified outcome", points: 0, evidence: "Lead status: unqualified" }] };
  }
  if (["interested", "qualified"].includes(detail.lead.status)) {
    factors.push({ label: "Pipeline progress", points: detail.lead.status === "qualified" ? 30 : 18, evidence: `Lead status: ${detail.lead.status}` });
  }
  if (detail.calls.some(call => call.duration_seconds >= 60)) {
    factors.push({ label: "Completed conversation", points: 20, evidence: "At least one call lasted 60 seconds" });
  }
  if (detail.messages.some(message => message.sender === "customer")) {
    factors.push({ label: "Customer replied", points: 15, evidence: "Customer message in conversation history" });
  }
  if (detail.followUps.some(item => !item.completed_at)) {
    factors.push({ label: "Next step scheduled", points: 10, evidence: "Open follow-up" });
  }
  if (!factors.length) return { score: null as number | null, factors };
  return { score: Math.min(100, factors.reduce((sum, factor) => sum + factor.points, 0)), factors };
}
