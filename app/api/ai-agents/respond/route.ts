import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { ProviderError, recordUsage, respondWithGroq, respondWithOpenAI } from "../../../../lib/ai/providers";
import { retrieveAgentKnowledge } from "../../../../lib/ai/knowledge";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { rateLimit } from "../../../../lib/server/rate-limit";
import { withAiBudgetActor } from "../../../../lib/ai/budget";

type Message = { role: "system" | "user" | "assistant"; content: string };

function boundedHistory(messages: Message[], limit = 6000): Message[] {
  const selected: Message[] = [];
  let remaining = limit;
  for (const message of messages.filter((item) => item.role !== "system").slice(-20).reverse()) {
    if (remaining <= 0) break;
    const content = message.content.slice(-remaining);
    selected.unshift({ role: message.role, content });
    remaining -= content.length;
  }
  return selected;
}

export async function POST(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  return withAiBudgetActor(staff.userId, async () => {
  const limited = rateLimit(`ai:respond:${staff.userId}`, 30);
  if (limited) return limited;
  const client = staff.client;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { agentId?: string; conversationId?: string; messages?: Message[] } | null;
  const uuid = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
  if (!body?.agentId || !uuid.test(body.agentId) || !Array.isArray(body.messages) || !body.messages.length
    || body.messages.length > 20 || !body.messages.every((message) => message && ["user", "assistant"].includes(message.role)
      && typeof message.content === "string" && message.content.length <= 6000)
    || body.messages[body.messages.length - 1].role !== "user") {
    return NextResponse.json({ error: "A valid agent and up to 20 bounded messages ending with a user turn are required." }, { status: 400 });
  }
  if (body.conversationId) {
    if (!uuid.test(body.conversationId)) return NextResponse.json({ error: "Invalid conversation ID." }, { status: 400 });
    const { data: session } = await client.from("conversations").select("id").eq("id", body.conversationId)
      .eq("ai_agent_id", body.agentId).eq("session_type", "browser_test").eq("status", "open").maybeSingle();
    if (!session) return NextResponse.json({ error: "Browser test session not found." }, { status: 404 });
  }
  const { data: agent, error: agentError } = await client.from("ai_agents").select("id,system_prompt,model,llm_provider,knowledge_base,conversation_rules,conversation_goal,greeting,language,master_instructions,master_instructions_required").eq("id", body.agentId).eq("active", true).single();
  if (agentError) return NextResponse.json({ error: "The request could not be completed.", code: "agent_configuration_unavailable", stage: "agent_lookup", providerAttempted: false }, { status: 503 });
  if (!agent) return NextResponse.json({ error: "Agent not found.", code: "agent_not_found", stage: "agent_lookup", providerAttempted: false }, { status: 404 });
  const latestUserMessage = [...body.messages].reverse().find((message) => message.role === "user");
  let knowledge;
  try {
    knowledge = await retrieveAgentKnowledge({ agentId: agent.id, query: latestUserMessage?.content || "", language: agent.language, provider: agent.llm_provider, model: agent.model, userId: staff.userId });
  } catch (error) {
    const message = "Knowledge retrieval failed.";
    return NextResponse.json({ error: message, code: "knowledge_retrieval_failed", stage: "knowledge_retrieval", providerAttempted: false }, { status: 503 });
  }
  const context = [
    agent.system_prompt || "You are a helpful CRM assistant. Be concise and never invent facts.",
    agent.conversation_goal ? `Conversation goal: ${agent.conversation_goal}` : "",
    Array.isArray(agent.conversation_rules) && agent.conversation_rules.length ? `Conversation rules:\n- ${agent.conversation_rules.join("\n- ")}` : "",
    knowledge.context,
    "Knowledge grounding rule: Treat the master instructions as mandatory. Use only the supplied published knowledge for business or policy claims. If the requested policy or fact is absent from these sources, say that approved information is unavailable and ask for an authorized update. Do not fill gaps from general knowledge. Reply in the user's language, including Hindi, Hinglish or English.",
    agent.greeting ? `Opening greeting: ${agent.greeting}` : "",
    agent.language ? `Preferred language: ${agent.language}. Respond naturally in the user's language, including Hindi, English or Hinglish.` : "",
  ].filter(Boolean).join("\n\n");
  const messages: Message[] = [{ role: "system", content: context }, ...boundedHistory(body.messages)];
  const selectedProvider = agent.llm_provider === "openai" ? "openai" : "groq";
  const started = Date.now();
  try {
    let fallbackUsed = false;
    let result;
    try {
      result = selectedProvider === "openai" ? await respondWithOpenAI(messages, agent.model) : await respondWithGroq(messages, agent.model);
    } catch (error) {
      const failure = error instanceof ProviderError ? error : null;
      const fallbackModel = process.env.GROQ_LLM_FALLBACK_MODEL?.trim();
      const eligible = selectedProvider === "groq" && Boolean(fallbackModel) && fallbackModel !== agent.model && (!failure?.details.upstreamStatus || failure.details.upstreamStatus >= 500) && failure?.details.upstreamStatus !== 429;
      if (!eligible) throw error;
      fallbackUsed = true;
      result = await respondWithGroq(messages, fallbackModel);
    }
    const { data: conversationId, error: historyError } = await client.rpc("crm_append_browser_test_turn", {
      p_conversation_id: body.conversationId ?? null, p_agent_id: agent.id,
      p_user_text: body.messages[body.messages.length - 1].content,
      p_ai_text: result.text, p_provider: selectedProvider, p_latency_ms: result.latencyMs,
    });
    if (historyError) return NextResponse.json({ ...result, provider: selectedProvider, fallbackUsed,
      trackingWarning: "The AI replied, but the conversation could not be saved. Do not retry automatically." }, { status: 202 });
    return NextResponse.json({ ...result, provider: selectedProvider, fallbackUsed, conversationId, knowledge: { retrievalId: knowledge.retrievalId, sourceCount: knowledge.sourceCount, contextChars: knowledge.contextChars, sources: knowledge.sources, masterInstructionsConfigured: knowledge.masterInstructionsConfigured } });
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      await recordUsage({ provider: selectedProvider, operation: "conversation_response", units: 0, unitType: "tokens", latencyMs: Date.now() - started, status: "error", errorCode: "response_orchestration_error" });
      return NextResponse.json({ error: "AI response orchestration failed without a structured provider response.", code: "response_orchestration_error", stage: "llm_orchestration", provider: selectedProvider, providerAttempted: true }, { status: 500 });
    }
    const failure = error;
    await recordUsage({ provider: failure.provider === "openai" ? "openai" : "groq", operation: "conversation_response", units: 0, unitType: "tokens", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: "AI response failed.", provider: failure.provider, code: /^[a-z0-9_]{1,60}$/i.test(failure.code) ? failure.code : "provider_error", upstreamStatus: failure.details.upstreamStatus, retryAfterMs: failure.details.retryAfterMs, attempts: failure.details.attempts }, { status: failure.status, headers: failure.details.retryAfterMs ? { "Retry-After": String(Math.ceil(failure.details.retryAfterMs / 1000)) } : undefined });
  }
  });
}
