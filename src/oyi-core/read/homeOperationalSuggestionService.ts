import type { OisContext } from "../../types/oisContext";
import type { CanonicalConversationRequest, IntelligenceFact } from "../contracts/canonicalConversation";
import { resolveIntentContract } from "../runtime/canonicalTurnResolution";
import { loadMaintenanceRequestFacts } from "../domains/maintenance/maintenanceEvidence";
import { loadVisitorAccessFacts } from "../domains/visitors/visitorEvidence";
import { loadSecurityIncidentFacts } from "../domains/security/securityEvidence";
import { loadHomeDeviceInventoryFacts } from "../domains/devices/deviceEvidence";
import { loadServiceAccountFacts, UTILITY_SERVICE_KEYS } from "../domains/utilities/utilityEvidence";
import { loadWalletTransactionFacts } from "../domains/wallet/walletEvidence";
import { loadAutomationFacts } from "../domains/automations/sceneAutomationEvidence";
import { loadCommunityPostFacts } from "../domains/community/communityEvidence";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { projectModuleEngagement } from "./homeModuleEngagementProjection";
import { projectUsageSuggestions } from "./homeUsageSuggestionProjection";
import { projectOperationalSuggestions } from "./homeOperationalSuggestionProjection";

export async function readHomeOperationalSuggestions(context:OisContext){
 if(context.surface!=="consumer"||!context.actor_id||!context.estate_id||!context.home_id)return {suggestions:[],partial:true};
 const scope={estateId:context.estate_id,homeId:context.home_id};
 const input:CanonicalConversationRequest={surface:"consumer",message:"What needs my attention?",estate_id:scope.estateId,home_id:scope.homeId,module:"home"};
 const contract=resolveIntentContract(input,null,{});
 const tasks:Array<{permission:string;load:()=>Promise<IntelligenceFact[]>}>=[
 {permission:"maintenance.read",load:()=>loadMaintenanceRequestFacts(input,context,contract)},
 {permission:"visitors.read",load:()=>loadVisitorAccessFacts(input,context,contract)},
 {permission:"security.read",load:()=>loadSecurityIncidentFacts(input,context,contract)},
 {permission:"devices.read",load:()=>loadHomeDeviceInventoryFacts(input,context)},
 {permission:"utilities.read",load:()=>loadServiceAccountFacts(input,context,contract,{domain:"utilities",onlyServiceKeys:UTILITY_SERVICE_KEYS})},
 {permission:"wallet.read",load:()=>loadWalletTransactionFacts(input,context,contract)},
 {permission:"automations.read",load:()=>loadAutomationFacts(input,context,contract)},
 {permission:"community.read",load:()=>loadCommunityPostFacts(input,context,contract)},
 ];
 const allowed=tasks.filter(t=>context.permissions.includes(t.permission));
 const outcomes=await Promise.allSettled(allowed.map(t=>t.load()));
 const facts=outcomes.flatMap(o=>o.status==="fulfilled"?o.value:[]);
 const partial=outcomes.some(o=>o.status==="rejected")||facts.some(f=>f.truth_state==="unavailable");
 const suggestions=projectOperationalSuggestions(facts,scope,context.permissions);
 const sourceDiagnostics=outcomes.map((o,i)=>({permission:allowed[i].permission,status:o.status,confirmed:o.status==="fulfilled"?o.value.filter(f=>f.truth_state==="confirmed").length:0,unavailable:o.status==="fulfilled"?o.value.filter(f=>f.truth_state==="unavailable").length:0}));
 const behavioralDiagnostics={device:"not_needed",module:"not_needed",deviceRows:0,threadRows:0,messageRows:0};
 let usagePartial=false;
 const deviceSuggestions: typeof suggestions=[];
 const moduleSuggestions: typeof suggestions=[];
 const loadDeviceUsage=async()=>{
 if(context.permissions.includes("devices.read")&&new Set(suggestions.map(s=>s.domain)).size<3&&!suggestions.some(s=>s.domain==="device")){
  behavioralDiagnostics.device="reading";
  try{
   const history=await supabaseAdmin.from("ai_execution_ledger").select("id,actor_user_id,initiator_id,estate_id,home_id,device_id,origin,execution_source,execution_status,verified,automation_reference,requested_at,metadata").eq("actor_user_id",context.actor_id).eq("estate_id",scope.estateId).eq("home_id",scope.homeId).eq("origin","app").eq("execution_source","app").eq("verified",true).eq("execution_status","executed").gte("requested_at",new Date(Date.now()-14*86400000).toISOString()).order("requested_at",{ascending:false}).limit(500);
   if(history.error||!Array.isArray(history.data)||history.data.length>=500){usagePartial=true;behavioralDiagnostics.device=history.error?"query_failed":"invalid_or_capped";}
   else {behavioralDiagnostics.deviceRows=history.data.length;deviceSuggestions.push(...projectUsageSuggestions(history.data,facts,{...scope,actorId:context.actor_id},context.permissions));behavioralDiagnostics.device="available";}
  }catch{usagePartial=true;behavioralDiagnostics.device="exception";}
 }
 };
 const loadModuleUsage=async()=>{
 if(new Set(suggestions.filter(x=>!x.id.startsWith("usage:")).map(x=>x.domain)).size<3){
  behavioralDiagnostics.module="reading";
  try{
   const since=new Date(Date.now()-14*86400000).toISOString();
   const threads=await supabaseAdmin.from("oyi_conversation_threads").select("id,user_id,surface,estate_id,home_id").eq("user_id",context.actor_id).eq("surface","consumer").eq("estate_id",scope.estateId).eq("home_id",scope.homeId).gte("updated_at",since).order("updated_at",{ascending:false}).limit(100);
   if(threads.error||!Array.isArray(threads.data)||threads.data.length>=100){usagePartial=true;behavioralDiagnostics.module=threads.error?"thread_query_failed":"threads_invalid_or_capped";}
   else if(threads.data.length){
    behavioralDiagnostics.threadRows=threads.data.length;
    const messages=await supabaseAdmin.from("oyi_conversation_messages").select("id,thread_id,user_id,role,created_at,metadata").in("thread_id",threads.data.map(t=>t.id)).eq("user_id",context.actor_id).eq("role","assistant").gte("created_at",since).order("created_at",{ascending:false}).limit(300);
    if(messages.error||!Array.isArray(messages.data)||messages.data.length>=300){usagePartial=true;behavioralDiagnostics.module=messages.error?"message_query_failed":"messages_invalid_or_capped";}
    else {behavioralDiagnostics.messageRows=messages.data.length;moduleSuggestions.push(...projectModuleEngagement(messages.data,threads.data,{...scope,actorId:context.actor_id},context.permissions));behavioralDiagnostics.module="available";}
   }else behavioralDiagnostics.module="available";
  }catch{usagePartial=true;behavioralDiagnostics.module="exception";}
 }
 };
 await Promise.all([loadDeviceUsage(),loadModuleUsage()]);
 console.info(JSON.stringify({message:"home_evidence_coverage",sources:sourceDiagnostics,behavioral:behavioralDiagnostics,operational_candidates:suggestions.length,device_usage_candidates:deviceSuggestions.length,module_usage_candidates:moduleSuggestions.length}));
 return {suggestions:[...suggestions,...deviceSuggestions,...moduleSuggestions],partial:partial||usagePartial};
}
