import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types";
export type QueueAction="start"|"pause"|"resume"|"stop";
export async function updateCampaignStatus(client:SupabaseClient,campaignId:string,action:QueueAction){const status:Database["public"]["Tables"]["call_campaigns"]["Row"]["status"]=action==="start"||action==="resume"?"running":action==="pause"?"paused":"stopped";return client.from("call_campaigns").update({status}).eq("id",campaignId).select().single();}
export async function enqueueConsentedLeads(client:SupabaseClient,campaignId:string,leadIds:string[]){
  return client.rpc("crm_enqueue_eligible_leads",{p_campaign_id:campaignId,p_lead_ids:leadIds});
}
