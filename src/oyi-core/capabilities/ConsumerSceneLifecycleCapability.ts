import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { canonicalizeSceneActions, createResidentSceneRoute, updateResidentSceneRoute, deleteResidentSceneRoute, executeResidentSceneRoute } from "../../routes/scenes";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
import { parseSceneMutation } from "../interpretation/sceneMutation";
import { loadThreadResultSetContext } from "../context/resultSetContext";
import { isTechnicalDeviceHiddenFromResidents } from "../../services/deviceInventoryVisibility";
import { randomUUID } from "crypto";

export const sceneLifecycleKey="scenes.lifecycle.confirmed";
const operations=["scene.create","scene.edit","scene.run","scene.delete"];
const norm=(v:unknown)=>String(v??"").trim().toLowerCase().replace(/\s+/g," ");
function scope(c:CanonicalConversationRequestContext){
 const actorId=c.actor?.id,homeId=c.oisContext?.home_id,estateId=c.oisContext?.estate_id;
 return c.input.surface==="consumer"&&actorId&&c.oisContext?.actor_id===actorId&&homeId&&estateId?{actorId,homeId,estateId}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
function sameActions(a:any,b:any){
 return Array.isArray(a)&&Array.isArray(b)&&a.length>0&&a.length===b.length&&a.every((x:any,i:number)=>x.device_id===b[i]?.device_id&&Object.keys(x.command||{}).length===Object.keys(b[i]?.command||{}).length&&Object.entries(x.command||{}).every(([k,v])=>b[i]?.command?.[k]===v));
}
function friendlySceneAction(a:{device_name?:string;command_code?:string;command:Record<string,unknown>}) {
 const code=String(a.command_code||Object.keys(a.command)[0]||"");
 const value=Object.values(a.command)[0];
 const channel=/^switch_\d+$/.test(code)?" (Channel "+code.slice(7)+")":"";
 return (a.device_name||"Selected device")+channel+": "+(typeof value==="boolean"&&/^(switch(?:_\d+)?|power|on)$/.test(code)?value?"turn on":"turn off":code.replace(/_/g," ")+": "+String(value));
}
async function draft(c:CapabilityContext):Promise<DomainResult>{
 const s=scope(c),p=parseSceneMutation(c.input.message);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 if(!p)return result("answered","Specify a scene name and action, for example Create a scene called Evening that turns off Bedroom Light, Rename scene Evening to Night, Run scene Night, or Delete scene Night. Nothing was changed.");
 if(!p.name||p.name.length>80||(p.newName!==undefined&&(!p.newName||p.newName.length>80)))return result("answered","Use a scene name of 1 to 80 characters.");
 let authority;try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current device control permission could not be verified.");}
 let target: {object_type:string;canonical_id:string;label:string;home_id:string;estate_id:string}={object_type:"scene",canonical_id:randomUUID(),label:p.name,home_id:s.homeId,estate_id:s.estateId};
 let state:Record<string,any>,summary:string,title:string;
 try{
 const rows=await supabaseAdmin.from("consumer_scenes").select("id,name,actions,enabled,updated_at").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(501);
 if(rows.error||!rows.data||rows.data.length>500)return result("unavailable","Could not verify the scene inventory.");
 if(p.operation==="scene.create"){
  if(rows.data.some(r=>norm(r.name)===norm(p.name)))return result("answered","A scene with this name already exists. Choose another name.");
  const devices=await supabaseAdmin.from("devices").select("*").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(501);
  if(devices.error||!devices.data||devices.data.length>500)return result("unavailable","Could not verify the device inventory.");
  const matches=devices.data.filter(d=>!isTechnicalDeviceHiddenFromResidents(d)&&norm(d.name)===norm(p.device));
  if(matches.length!==1)return result("answered","Specify a unique device name from Devices. Nothing was saved.");
  const device=matches[0];
  const actions=await canonicalizeSceneActions(authority.req,[{device_id:String(device.id),command:{[p.channel||"switch"]:p.desired}}]);
  state={name:p.name,actions};
  title="Create scene";summary=title+" "+p.name+" with "+actions.map(friendlySceneAction).join("; ")+"? Saving does not operate devices.";
 }else{
  let matches=rows.data.filter(r=>norm(r.name)===norm(p.name));
  if(/^(that|this|it)$/i.test(p.name) || (!matches.length && norm(p.name)==="test")){
   const previous=c.input.thread_id?await loadThreadResultSetContext(c.input.thread_id):null;
   const ref=previous?.domain==="scenes"?previous.selected_object_ref:null;
   matches=ref?.object_type==="scene"?rows.data.filter(r=>String(r.id)===ref.canonical_id && (norm(p.name)!=="test" || /^test\b/i.test(String(r.name)))):[];
  }
  if(matches.length!==1)return result("answered","Specify the exact scene name in this home. Nothing was changed.");
  const row=matches[0];if(!row.updated_at)return result("unavailable","Could not verify the scene revision.");
  target={...target,canonical_id:String(row.id),label:String(row.name)};
  state={expected_updated_at:row.updated_at};
  if(p.operation==="scene.edit"){
   if(rows.data.some(r=>r.id!==row.id&&norm(r.name)===norm(p.newName)))return result("answered","Another scene already has that name.");
   state.name=p.newName;state.original_actions=row.actions;title="Rename scene";summary="Rename "+row.name+" to "+p.newName+"? Device actions stay unchanged.";
  }else if(p.operation==="scene.run"){
   if(row.enabled!==true)return result("answered","This scene is disabled.");
   if(!Array.isArray(row.actions)||!row.actions.length)return result("answered","This scene has no device actions.");
   const actions=await canonicalizeSceneActions(authority.req,row.actions);
   state.actions=actions;title="Run scene";summary="Run "+row.name+"? This may operate real devices: "+actions.map(friendlySceneAction).join("; ")+".";
  }else{title="Delete scene";summary="Permanently delete "+row.name+"? No device command will be sent.";}
 }
 }catch{return result("unavailable","Could not validate the scene or device channel. Specify an exact device and channel if needed. Nothing was changed.");}
 const workflow=await workflowService.create({...c.resolvedTurn,capability_key:sceneLifecycleKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:p.operation,requestedState:state});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:title,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:sceneLifecycleKey,target_id:target.canonical_id,target_type:"scene",label:target.label,title,summary,command:p.operation,confirm_label:title,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
export class ConsumerSceneLifecycleAdapter implements OyiDomainActionAdapter{
 domain="scenes";
 constructor(private context:CanonicalConversationRequestContext){}
 async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>,op=action.requested_operation;
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="scene"||!action.approved_at||action.status!=="sent"||!operations.includes(op)||!state||(op==="scene.create"?state.name!==action.target.label||!state.actions?.length:typeof state.expected_updated_at!=="string"))return {status:"provider_rejected",safe_error:{message:"Scene approval or scope mismatch."}};
  try{
   const authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});
   let code=200,body:any=null;const res={status(n:number){code=n;return this;},json(p:any){body=p;return this;}};
   const req={...authority.req,params:{id:action.target.canonical_id},headers:{"idempotency-key":action.action_id},expectedSceneRevision:state.expected_updated_at,body:op==="scene.create"?{name:state.name,actions:state.actions}:op==="scene.edit"?{name:state.name}:{}};
   if(op==="scene.create")await createResidentSceneRoute({...req,governedSceneId:action.target.canonical_id},res);
   else if(op==="scene.edit")await updateResidentSceneRoute(req,res);
   else if(op==="scene.delete")await deleteResidentSceneRoute(req,res);
   else await executeResidentSceneRoute(req,res);
   if(code>=400||!body)return {status:"provider_rejected",safe_error:{message:"Scene request rejected. Review the current scene before retrying."}};
   if(op==="scene.run"){
    const actions=Array.isArray(body.actions)?body.actions:[];
    const verified=body.scene_id===action.target.canonical_id&&body.status==="completed"&&actions.length===state.actions?.length&&actions.length>0&&actions.every((a:any)=>a.status==="completed");
    return {status:verified?"confirmed":"unobservable",result:{scene_id:body.scene_id,scene_run_id:body.scene_run_id,status:body.status,counts:body.counts},safe_error:verified?null:{message:"Not all scene actions were confirmed. Review the scene run before retrying."}};
   }
   return {status:"provider_accepted",result:{scene_id:body.id,updated_at:body.updated_at,deleted:op==="scene.delete"&&body.ok===true}};
  }catch{return {status:"unobservable",safe_error:{message:"Scene outcome uncertain. Check Scenes before retrying."}};}
 }
 async verify(action:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>,op=action.requested_operation;
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId)return {status:"unobservable"};
  if(op==="scene.run")return execution;
  const {data,error}=await supabaseAdmin.from("consumer_scenes").select("id,name,actions,enabled,updated_at").eq("id",action.target.canonical_id).eq("home_id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
  const match=execution.result?.scene_id===action.target.canonical_id&&!error&&(op==="scene.delete"?!data&&execution.result?.deleted===true:!!data&&data.name===state.name&&data.updated_at===execution.result?.updated_at&&sameActions(op==="scene.create"?state.actions:state.original_actions,data.actions));
  return match?{status:"confirmed",result:execution.result,evidence:[{type:"scene_lifecycle_verified"}]}:{status:"unobservable",result:execution.result};
 }
}
export function buildConsumerSceneLifecycleCapability():CapabilityModule{
 return {key:sceneLifecycleKey,domain:"scenes",rolloutStatus:"enabled",operations,supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["devices.control"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="scenes"&&operations.includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
