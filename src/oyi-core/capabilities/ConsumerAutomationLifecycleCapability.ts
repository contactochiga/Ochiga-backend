import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { updateResidentAutomationRoute, testResidentAutomationRoute, deleteResidentAutomationRoute } from "../../routes/scenes";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
export const automationLifecycleCapabilityKey="automations.lifecycle.confirmed";
export function parseAutomationLifecycle(message:string){
 const m=message.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(pause|disable|resume|enable|activate|test|delete|remove)\s+(?:my\s+|the\s+)?(?:automation\s+(.+?)|(.+?)\s+automation)[.!]?$/i);
 if(!m)return null;
 const name=(m[2]||m[3]||"").trim().replace(/^["']|["']$/g,"");
 if(!name||/^(this|that|it)$/i.test(name))return null;
 const operation=/^test$/i.test(m[1])?"automation.test":/^(delete|remove)$/i.test(m[1])?"automation.delete":/^(pause|disable)$/i.test(m[1])?"automation.pause":"automation.resume";
 return {name,operation,enabled:operation==="automation.resume"};
}
function scope(context:CanonicalConversationRequestContext){
 const actorId=context.actor?.id,homeId=context.oisContext?.home_id,estateId=context.oisContext?.estate_id;
 return context.input.surface==="consumer"&&actorId&&context.oisContext?.actor_id===actorId&&homeId&&estateId?{actorId,homeId,estateId}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
async function draft(context:CapabilityContext):Promise<DomainResult>{
 const s=scope(context),parsed=parseAutomationLifecycle(String(context.input.message||""));
 if(!s)return result("permission_restricted","Select an authorized home first.");
 if(!parsed)return result("answered","Specify the exact automation name and whether to pause, resume, test or delete it.");
 try{await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current device control permission could not be verified.");}
 const {data,error}=await supabaseAdmin.from("consumer_automations").select("id,name,enabled,updated_at,trigger,actions").eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200);
 if(error)return result("unavailable","Could not load automations for this home.");
 const matches=(data||[]).filter(row=>String(row.name).trim().toLowerCase()===parsed.name.toLowerCase());
 if(matches.length!==1)return result("answered",matches.length?"Multiple rules have that name. Select the intended rule in Automation.":"No matching automation in this home.");
 const row=matches[0];if(parsed.operation==="automation.delete"&&row.enabled!==false)return result("answered","Pause this automation before requesting deletion.");
 if(["automation.pause","automation.resume"].includes(parsed.operation)&&row.enabled===parsed.enabled)return result("answered",row.name+" is already "+(parsed.enabled?"active":"paused")+".");
 if(!row.updated_at)return result("unavailable","Cannot verify the rule revision.");
 const operation=parsed.operation;
 const target={object_type:"automation",canonical_id:String(row.id),label:String(row.name),estate_id:s.estateId,home_id:s.homeId};
 const workflow=await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:operation,requestedState:{enabled:parsed.enabled,expected_updated_at:row.updated_at}});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent change is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const title=operation==="automation.test"?"Test automation":operation==="automation.delete"?"Delete automation":parsed.enabled?"Resume automation":"Pause automation";
 const summary=title+" "+row.name+"? "+(operation==="automation.test"?"This test may operate real devices.":operation==="automation.delete"?"This permanently removes the paused rule.":parsed.enabled?"Future scheduled runs will operate real devices.":"Future scheduled runs will stop; actions already dispatched may continue.");
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:title,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:automationLifecycleCapabilityKey,target_id:target.canonical_id,target_type:"automation",label:target.label,title,summary,command:operation,confirm_label:title,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
export class ConsumerAutomationLifecycleAdapter implements OyiDomainActionAdapter{
 domain="automations";
 constructor(private context:CanonicalConversationRequestContext){}
 async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>;
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="automation"||!action.approved_at||action.status!=="sent"||typeof state?.expected_updated_at!=="string"||typeof state.enabled!=="boolean"||(!["automation.test","automation.delete"].includes(action.requested_operation)&&action.requested_operation!==(state.enabled?"automation.resume":"automation.pause")))return {status:"provider_rejected",safe_error:{message:"Automation approval or scope mismatch."}};
  let authority;try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return {status:"provider_rejected",safe_error:{message:"Current permission could not be verified."}};}
  let httpStatus=200;let body:any=null;const response={status(code:number){httpStatus=code;return this;},json(payload:any){body=payload;return this;}};
  try{const req={...authority.req,params:{id:action.target.canonical_id},headers:{"idempotency-key":action.action_id},body:{enabled:state.enabled},expectedAutomationRevision:state.expected_updated_at};
   const operation=action.requested_operation;
   if(operation==="automation.test")await testResidentAutomationRoute(req,response);else if(operation==="automation.delete")await deleteResidentAutomationRoute(req,response);else await updateResidentAutomationRoute(req,response);
   if(httpStatus>=400||!body)return {status:"provider_rejected",safe_error:{message:"Rule update rejected. Review the current automation before retrying."}};
   if(operation==="automation.test"){const rows=Array.isArray(body.actions)?body.actions:[];const verified=body.status==="succeeded"&&rows.length>0&&rows.every((row:any)=>row.status==="completed");return {status:verified?"confirmed":rows.some((row:any)=>["accepted","pending_confirmation"].includes(row.status))?"unobservable":"failed",result:{automation_run_id:body.automation_run_id,status:body.status,counts:body.counts},safe_error:verified?null:{message:"Not all test actions were verified. Review the run history before retrying."}};}
   return {status:"provider_accepted",result:{automation_id:body.id,updated_at:body.updated_at,deleted:operation==="automation.delete"}};
  }catch{return {status:"unobservable",safe_error:{message:"Update outcome uncertain. Check the automation before retrying."}};}
 }
 async verify(action:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>;
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId)return {status:"unobservable"};
  const {data,error}=await supabaseAdmin.from("consumer_automations").select("id,enabled,next_run_at,updated_at").eq("id",action.target.canonical_id).eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
  if(action.requested_operation==="automation.delete"){if(error||data||execution.result?.deleted!==true||execution.result?.automation_id!==action.target.canonical_id)return {status:"unobservable",result:execution.result};return {status:"confirmed",result:{automation_id:action.target.canonical_id,deleted:true}};}
  if(error||!data||data.enabled!==state.enabled||!execution.result?.updated_at||data.updated_at!==execution.result.updated_at||(state.enabled?!data.next_run_at:!!data.next_run_at))return {status:"unobservable",result:execution.result};
  return {status:"confirmed",result:{automation_id:data.id,enabled:data.enabled,next_run_at:data.next_run_at},evidence:[{type:"automation_lifecycle_verified",enabled:data.enabled}]};
 }
}
export function buildConsumerAutomationLifecycleCapability():CapabilityModule{
 return {key:automationLifecycleCapabilityKey,domain:"automations",rolloutStatus:"enabled",operations:["automation.pause","automation.resume","automation.test","automation.delete"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["devices.control"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="automations"&&["automation.pause","automation.resume","automation.test","automation.delete"].includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
