import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { executeResidentSceneRoute } from "../../routes/scenes";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";

export const sceneExecutionCapabilityKey = "scenes.run.confirmed";
function scope(context: CanonicalConversationRequestContext) {
  const actorId=context.actor?.id, homeId=context.oisContext?.home_id, estateId=context.oisContext?.estate_id;
  return context.input.surface==="consumer" && actorId && context.oisContext?.actor_id===actorId && homeId && estateId ? {actorId,homeId,estateId}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
export function sceneRunName(message:string):string|null {
  const match=message.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:run|activate|start)\s+(?:my\s+|the\s+)?(?:scene\s+(.+?)|(.+?)\s+scene)[.!]?$/i);
  const name=(match?.[1]||match?.[2]||"").trim().replace(/^["']|["']$/g,"");
  return name && !/^(this|that|it)$/i.test(name)?name:null;
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
  const s=scope(context);
  if(!s)return result("permission_restricted","Select an authorized home first.");
  const name=sceneRunName(String(context.input.message||""));
  if(!name)return result("answered","Specify the exact scene name, for example Run my Good Night scene.");
  try {await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}
  catch{return result("permission_restricted","I could not verify your current device control permission.");}
  const {data,error}=await supabaseAdmin.from("consumer_scenes").select("id,name,actions,updated_at,enabled").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200);
  if(error)return result("unavailable","I could not retrieve the scenes for this home.");
  const matches=(data||[]).filter(row=>String(row.name).trim().toLowerCase()===name.toLowerCase());
  if(matches.length!==1)return result("answered",matches.length?"More than one scene has that name. Use Scenes to select the intended one.":"I could not find that exact scene in this home.");
  const scene=matches[0];
  if(scene.enabled===false||!scene.updated_at||!Array.isArray(scene.actions)||!scene.actions.length)return result("answered","This scene is not ready to run.");
  const target={object_type:"scene",canonical_id:String(scene.id),label:String(scene.name),estate_id:s.estateId,home_id:s.homeId};
  const workflow=await workflowService.create({...context.resolvedTurn,capability_key:sceneExecutionCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"scene.run",requestedState:{expected_updated_at:scene.updated_at,action_count:scene.actions.length}});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent scene run is already pending.");
  await workflowService.attachAction(workflow,action.action_id);
  const summary="Run "+scene.name+" with "+scene.actions.length+" configured device actions? This operates real devices.";
  return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:"Run scene",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:sceneExecutionCapabilityKey,target_id:target.canonical_id,target_type:"scene",label:target.label,title:"Run scene",summary,command:"scene.run",confirm_label:"Run scene",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
export class ConsumerSceneExecutionAdapter implements OyiDomainActionAdapter{
  domain="scenes";
  constructor(private context:CanonicalConversationRequestContext){}
  async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
    const s=scope(this.context), state=action.requested_state as Record<string,any>;
    if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="scene"||action.requested_operation!=="scene.run"||!action.approved_at||action.status!=="sent"||typeof state?.expected_updated_at!=="string")return {status:"provider_rejected",safe_error:{message:"Scene approval or scope mismatch."}};
    let authority;
    try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return {status:"provider_rejected",safe_error:{message:"Current device control permission could not be verified."}};}
    let httpStatus=200;let body:any=null;
    const response={status(code:number){httpStatus=code;return this;},json(payload:any){body=payload;return this;}};
    try{
      await executeResidentSceneRoute({...authority.req,params:{id:action.target.canonical_id},headers:{"idempotency-key":action.action_id},expectedSceneRevision:state.expected_updated_at},response);
      if(httpStatus>=400||!body)return {status:"provider_rejected",safe_error:{message:"Scene run was rejected. Review the scene before retrying."}};
      const rows=Array.isArray(body.actions)?body.actions:[];
      const verified=rows.length===state.action_count&&rows.length>0&&rows.every((row:any)=>row.status==="completed");
      const pending=rows.some((row:any)=>["accepted","pending_confirmation"].includes(row.status));
      const outcome={scene_run_id:body.scene_run_id,verified:rows.filter((row:any)=>row.status==="completed").length,total:rows.length,status:body.status};
      return {status:verified?"confirmed":pending?"unobservable":"failed",result:outcome,safe_error:verified?null:{message:"Not all scene actions were verified. Check the scene run history before retrying."}};
    }catch{return {status:"unobservable",safe_error:{message:"Scene execution outcome is uncertain. Check run history before retrying."}};}
  }
}
export function buildConsumerSceneExecutionCapability():CapabilityModule{
  return {key:sceneExecutionCapabilityKey,domain:"scenes",rolloutStatus:"enabled",operations:["scene.run"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["devices.control"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="scenes"&&frame.operation==="scene.run",resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
