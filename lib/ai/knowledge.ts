import { createClient } from "../supabase/server";

const MAX_CONTEXT_CHARS = 12000;
const MAX_SOURCES = 8;

type RetrievedRow = { source_type: "document" | "faq"; source_id: string; title: string; content: string; category_id: string | null; relevance_score: number; version: number; policy_expires_at: string | null };

export async function retrieveAgentKnowledge(input: { agentId: string; query: string; language?: string; provider?: string; model?: string; userId: string }) {
  const client = await createClient();
  const { data: agent, error: agentError } = await client.from("ai_agents").select("master_instructions,master_instructions_required").eq("id", input.agentId).single();
  if (agentError) throw new Error(`Knowledge configuration could not be loaded: ${agentError.message}`);
  const { data, error } = await client.rpc("retrieve_agent_knowledge", { p_agent_id: input.agentId, p_query: input.query.trim(), p_max_sources: MAX_SOURCES });
  if (error) throw new Error(`Knowledge retrieval is unavailable: ${error.message}`);
  const rows = (data || []) as RetrievedRow[];
  const master = typeof agent.master_instructions === "string" ? agent.master_instructions.trim() : "";
  const masterText = master || "No approved master instructions have been configured. Do not infer or invent business policies; clearly state that approved content is unavailable.";
  const chunks: string[] = [`[MANDATORY MASTER INSTRUCTIONS]\n${masterText}`];
  if (chunks[0].length > MAX_CONTEXT_CHARS) throw new Error(`Mandatory master instructions exceed the ${MAX_CONTEXT_CHARS}-character context limit. Shorten or split the approved instructions before saving.`);
  const sources: Array<{ sourceType: string; sourceId: string | null; title: string; relevanceScore: number; version: number | null; contentChars: number }> = [{ sourceType: "master_instructions", sourceId: input.agentId, title: "Mandatory master instructions", relevanceScore: 1, version: null, contentChars: masterText.length }];
  let chars = chunks[0].length;
  for (const row of rows) {
    const available = MAX_CONTEXT_CHARS - chars - 80;
    if (available <= 0) break;
    const content = row.content.slice(0, available);
    const chunk = `[${row.source_type.toUpperCase()}] ${row.title}\n${content}`;
    if (chars + chunk.length + 2 > MAX_CONTEXT_CHARS) continue;
    chunks.push(chunk);
    chars += chunk.length + 2;
    sources.push({ sourceType: row.source_type, sourceId: row.source_id, title: row.title, relevanceScore: Number(row.relevance_score || 0), version: row.version, contentChars: content.length });
  }
  const { data: retrieval, error: retrievalError } = await client.from("ai_knowledge_retrievals").insert({ agent_id: input.agentId, query_text: input.query, language: input.language || "auto", provider: input.provider || null, model: input.model || null, source_count: sources.length, context_chars: chars, created_by: input.userId }).select("id").single();
  if (retrievalError) throw new Error(`Knowledge source tracking failed: ${retrievalError.message}`);
  const sourceRows = sources.map((source) => ({ retrieval_id: retrieval.id, source_type: source.sourceType, source_id: source.sourceId, title: source.title, relevance_score: source.relevanceScore, version: source.version, content_chars: source.contentChars }));
  const { error: sourceError } = await client.from("ai_knowledge_retrieval_sources").insert(sourceRows);
  if (sourceError) throw new Error(`Knowledge source tracking failed: ${sourceError.message}`);
  return { context: chunks.join("\n\n"), retrievalId: retrieval.id as string, sources, sourceCount: sources.length, contextChars: chars, masterInstructionsConfigured: Boolean(master), masterInstructionsRequired: agent.master_instructions_required !== false };
}
