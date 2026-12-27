import { NextResponse } from "next/server";
import { ProviderError, recordUsage, respondWithGroq, respondWithOpenAI } from "../../../../lib/ai/providers";
import { retrieveAgentKnowledge } from "../../../../lib/ai/knowledge";
import { createClient } from "../../../../lib/supabase/server";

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
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const body = await request.json().catch(() => null) as { agentId?: string; conversationId?: string; messages?: Message[] } | null;
  if (!body?.agentId || !Array.isArray(body.messages) || !body.messages.length) return NextResponse.json({ error: "agentId and messages are required." }, { status: 400 });
  const { data: agent, error: agentError } = await client.from("ai_agents").select("id,system_prompt,model,llm_provider,knowledge_base,conversation_rules,conversation_goal,greeting,language,master_instructions,master_instructions_required").eq("id", body.agentId).single();
  if (agentError) return NextResponse.json({ error: agentError.message, code: "agent_configuration_unavailable", stage: "agent_lookup", providerAttempted: false }, { status: 503 });
  if (!agent) return NextResponse.json({ error: "Agent not found.", code: "agent_not_found", stage: "agent_lookup", providerAttempted: false }, { status: 404 });
  const latestUserMessage = [...body.messages].reverse().find((message) => message.role === "user");
  let knowledge;
  try {
    knowledge = await retrieveAgentKnowledge({ agentId: agent.id, query: latestUserMessage?.content || "", language: agent.language, provider: agent.llm_provider, model: agent.model, userId: user.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Knowledge retrieval failed.";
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
    let conversationId = body.conversationId;
    if (!conversationId) {
      const created = await client.from("conversations").insert({ ai_agent_id: agent.id, channel: "internal", session_type: "browser_test", status: "open", last_message_at: new Date().toISOString() }).select("id").single();
      conversationId = created.data?.id;
    }
    const latestUser = body.messages[body.messages.length - 1];
    if (conversationId && latestUser) await client.from("conversation_messages").insert({ conversation_id: conversationId, sender: "customer", content: latestUser.content, provider: "browser" });
    if (conversationId) await client.from("conversation_messages").insert({ conversation_id: conversationId, sender: "ai", content: result.text, provider: selectedProvider, latency_ms: result.latencyMs });
    return NextResponse.json({ ...result, provider: selectedProvider, fallbackUsed, conversationId, knowledge: { retrievalId: knowledge.retrievalId, sourceCount: knowledge.sourceCount, contextChars: knowledge.contextChars, sources: knowledge.sources, masterInstructionsConfigured: knowledge.masterInstructionsConfigured } });
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      await recordUsage({ provider: selectedProvider, operation: "conversation_response", units: 0, unitType: "tokens", latencyMs: Date.now() - started, status: "error", errorCode: "response_orchestration_error" });
      return NextResponse.json({ error: "AI response orchestration failed without a structured provider response.", code: "response_orchestration_error", stage: "llm_orchestration", provider: selectedProvider, providerAttempted: true }, { status: 500 });
    }
    const failure = error;
    await recordUsage({ provider: failure.provider === "openai" ? "openai" : "groq", operation: "conversation_response", units: 0, unitType: "tokens", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: failure.message, provider: failure.provider, code: failure.code, upstreamStatus: failure.details.upstreamStatus, retryAfterMs: failure.details.retryAfterMs, rateLimitHeaders: failure.details.rateLimitHeaders, attempts: failure.details.attempts }, { status: failure.status, headers: failure.details.retryAfterMs ? { "Retry-After": String(Math.ceil(failure.details.retryAfterMs / 1000)) } : undefined });
  }
}
