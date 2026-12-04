import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { executeResidentSceneRoute, createResidentSceneRoute, updateResidentSceneRoute, deleteResidentSceneRoute } from "../../routes/scenes";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";

import { randomUUID } from "crypto";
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
async function managementDraft(context:CapabilityContext):Promise<DomainResult>{
 const s=scope(context);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 const operation=context.resolvedTurn.semantic_frame.operation;
 const message=String(context.input.message||"").trim();
 const match=operation==="scene.delete"?message.match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:delete|remove)\s+(?:my\s+|the\s+)?(?:scene\s+(.+?)|(.+?)\s+scene)[.!]?$/i):message.match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:create|make|edit|change)\s+(?:a\s+|my\s+|the\s+)?(?:scene\s+(.+?)|(.+?)\s+scene)\s+to\s+turn\s+(on|off)\s+(?:my\s+|the\s+)?(.+?)[.!]?$/i);
 if(!match)return result("answered","Specify the exact scene name and device action, for example Create a Good Night scene to turn off Bedroom Light.");
 const name=(match[1]||match[2]||"").trim().replace(/^["']|["']$/g,"");
 if(!name||name.length>80||/^(this|that|it)$/i.test(name))return result("answered","Specify a unique scene name.");
 try{await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current device control permission could not be verified.");}
 const {data,error}=await supabaseAdmin.from("consumer_scenes").select("id,name,actions,updated_at").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200);
 if(error)return result("unavailable","Could not verify existing scenes.");
 const matches=(data||[]).filter(row=>String(row.name).trim().toLowerCase()===name.toLowerCase());
 if(operation==="scene.create"?matches.length>0:matches.length!==1)return result("answered",operation==="scene.create"?"That scene name already exists.":"Select a unique existing scene.");
 const row=matches[0];
 if(operation!=="scene.create"&&!row?.updated_at)return result("unavailable","Could not verify the scene revision.");
 let actions:any[]=[],deviceLabel="";
 if(operation!=="scene.delete"){
  const devices=await supabaseAdmin.from("devices").select("id,name").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(500);
  if(devices.error)return result("unavailable","Could not verify devices.");
  const selected=(devices.data||[]).filter(d=>String(d.name).trim().toLowerCase()===String(match[4]).trim().toLowerCase());
  if(selected.length!==1)return result("answered","Specify a unique device in this home.");
  const device=selected[0];deviceLabel=String(device.name);
  let key="switch";
  if(operation==="scene.edit"){
   if(!Array.isArray(row.actions)||row.actions.length!==1||row.actions[0].device_id!==device.id)return result("answered","Use the Scene editor for changing devices or multiple actions.");
   const entries=Object.entries(row.actions[0].command||{});
   if(entries.length!==1||typeof entries[0][1]!=="boolean"||! /^(switch|switch_[1-9][0-9]*|power)$/.test(entries[0][0]))return result("answered","Use the Scene editor for this action.");
   key=entries[0][0];
  }
  actions=[{device_id:device.id,command:{[key]:match[3].toLowerCase()==="on"}}];
 }
 const target={object_type:"scene",canonical_id:operation==="scene.create"?randomUUID():String(row.id),label:operation==="scene.create"?name:String(row.name),estate_id:s.estateId,home_id:s.homeId};
 const state={name:target.label,actions,expected_updated_at:row?.updated_at||null};
 const workflow=await workflowService.create({...context.resolvedTurn,capability_key:sceneExecutionCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:operation,requestedState:state});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent request is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const title=operation==="scene.delete"?"Delete scene":operation==="scene.create"?"Create scene":"Edit scene";
 const summary=operation==="scene.delete"?"Permanently remove "+target.label+"?":title+" "+target.label+" to turn "+match[3].toLowerCase()+" "+deviceLabel+"? Saving does not operate devices.";
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:title,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:sceneExecutionCapabilityKey,target_id:target.canonical_id,target_type:"scene",label:target.label,title,summary,command:operation,confirm_label:title,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
 if(["scene.create","scene.edit","scene.delete"].includes(context.resolvedTurn.semantic_frame.operation))return managementDraft(context);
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
    if(["scene.create","scene.edit","scene.delete"].includes(action.requested_operation)){
      if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="scene"||!action.approved_at||action.status!=="sent"||state?.name!==action.target.label||(action.requested_operation!=="scene.create"&&typeof state.expected_updated_at!=="string"))return {status:"provider_rejected",safe_error:{message:"Scene approval mismatch."}};
      try{
       const authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});
       let code=200;let body:any=null;const response={status(n:number){code=n;return this;},json(p:any){body=p;return this;}};
       const req={...authority.req,params:{id:action.target.canonical_id},governedSceneId:action.target.canonical_id,expectedSceneRevision:state.expected_updated_at,body:{name:state.name,actions:state.actions}};
       if(action.requested_operation==="scene.create")await createResidentSceneRoute(req,response);
       else if(action.requested_operation==="scene.edit")await updateResidentSceneRoute(req,response);
       else await deleteResidentSceneRoute(req,response);
       if(code>=400||!body||body.id!==action.target.canonical_id)return {status:"provider_rejected",safe_error:{message:"Scene change rejected. Review the current scene."}};
       const read=await supabaseAdmin.from("consumer_scenes").select("id,name,actions,updated_at").eq("id",action.target.canonical_id).eq("home_id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
       const expected=state.actions?.[0], actual=read.data?.actions?.[0], key=Object.keys(expected?.command||{})[0];
       const verified=!read.error&&(action.requested_operation==="scene.delete"?!read.data:!!read.data&&read.data.name===state.name&&read.data.updated_at===body.updated_at&&read.data.actions?.length===1&&actual?.device_id===expected?.device_id&&!!key&&actual?.command?.[key]===expected.command[key]);
       return {status:verified?"confirmed":"unobservable",result:{scene_id:body.id,operation:action.requested_operation},safe_error:verified?null:{message:"Could not verify saved scene state. Check Scenes before retrying."}};
      }catch{return {status:"unobservable",safe_error:{message:"Scene change outcome uncertain. Check Scenes before retrying."}};}
    }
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
  return {key:sceneExecutionCapabilityKey,domain:"scenes",rolloutStatus:"enabled",operations:["scene.run","scene.create","scene.edit","scene.delete"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["devices.control"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="scenes"&&["scene.run","scene.create","scene.edit","scene.delete"].includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
