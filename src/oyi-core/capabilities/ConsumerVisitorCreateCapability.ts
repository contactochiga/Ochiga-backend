import type { Request, Response } from "express";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiWorkflow } from "../contracts/workflow";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { hasPermission, permissionsForRole, emitAuditEvent } from "../../core/foundation";
import { householdDeniedPermissions } from "../../core/foundation/householdPermissions";
import { resolveOisContext } from "../../services/context/contextResolutionService";
import type { AuthUser } from "../../middleware/auth";
import { createGovernedVisitor, approveGovernedVisitor, denyGovernedVisitor } from "../../controllers/visitorController";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
import { parseVisitorDecision, parseVisitorDraftStart, visitorDraftMissing, visitorDraftInput, type VisitorDraftFields } from "../interpretation/visitorMutation";
import { randomUUID } from "crypto";
import { visitorExtendedExpiry, extendVisitorAccessExpiry } from "../../services/visitorAccessTransition";

export const visitorCreateKey="visitors.create.confirmed";
export const visitorApprovalKey="visitors.approve.confirmed";
function scope(c:CanonicalConversationRequestContext){
 const actorId=c.actor?.id, homeId=c.oisContext?.home_id, estateId=c.oisContext?.estate_id;
 return c.input.surface==="consumer"&&actorId&&c.oisContext?.actor_id===actorId&&homeId&&estateId?{actorId,homeId,estateId}:null;
}
type Scope=NonNullable<ReturnType<typeof scope>>;
async function authority(s:Scope,permission:"visitors.create"|"visitors.manage"="visitors.create"){
 const {data:user,error}=await supabaseAdmin.from("users").select("id,role,email,permission_scopes").eq("id",s.actorId).maybeSingle();
 if(error||!user)return null;
 const {data:membership,error:me}=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("home_id",s.homeId).eq("user_id",s.actorId).maybeSingle();
 if(me||membership?.status!=="active")return null;
 const denied=householdDeniedPermissions(membership.permissions,membership.status);
 const scopes=Array.isArray(user.permission_scopes)?user.permission_scopes:[];
 const actor={...user,estate_id:s.estateId,home_id:s.homeId,permission_scopes:scopes,household_denied_permissions:denied,permissions:permissionsForRole(user.role,scopes).filter(p=>!denied.includes(p))} as AuthUser;
 const context=await resolveOisContext(actor,{surface:"consumer",estate_id:s.estateId,home_id:s.homeId});
 return context.home_id===s.homeId&&context.estate_id===s.estateId&&hasPermission(actor,permission)?{actor,context}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
export function visitorCreateSummary(name:string,phone:string,hours:number){
 return name+" · phone ending "+phone.slice(-4)+" · valid for "+hours+" hour(s) from creation. Facility approval is required before entry. This creates a real visitor access credential; it does not send an invitation to the visitor or open a gate.";
}
async function draft(c:CapabilityContext,pending:OyiWorkflow|null=null,fields?:VisitorDraftFields):Promise<DomainResult>{
 const s=scope(c);if(!s)return result("permission_restricted","Select your authorised home first.");
 const partial=fields??parseVisitorDraftStart(c.input.message);
 if(!partial)return result("answered","Please provide the visitor name, phone number and immediate validity (1–12 hours), for example: Create a visitor pass for James with phone [number] valid for 2 hours. Scheduled arrivals are not supported here yet. No pass was created.");
 try{if(!await authority(s))return result("permission_restricted","Your current visitor creation permission could not be verified.");}catch{return result("unavailable","Visitor permission evidence could not be retrieved.");}
 const missing=visitorDraftMissing(partial);
 if(missing){
  const target={object_type:"visitor_access",canonical_id:pending?.target?.canonical_id||randomUUID(),label:"New visitor pass",estate_id:s.estateId,home_id:s.homeId};
  const workflow=pending?await workflowService.update(pending,{unresolved_inputs:[missing],metadata:{visitor_fields:partial}}):await workflowService.create({...c.resolvedTurn,domain:"visitors",operation:"visitor.create",capability_key:visitorCreateKey,target},"awaiting_clarification",{surface:"consumer",target,unresolved_inputs:[missing],metadata:{visitor_fields:partial},expires_at:new Date(Date.now()+600000).toISOString()});
  return visitorClarification(workflow,missing);
 }
 const p={name:partial.name!,phone:partial.phone!,hours:partial.hours!};
 // A pending equivalent request must not issue two active credentials.
 const existing=await supabaseAdmin.from("visitor_access").select("id").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("created_by",s.actorId).eq("visitor_phone",p.phone).in("status",["active","pending","approved"]).gt("expires_at",new Date().toISOString()).limit(1);
 if(existing.error)return result("unavailable","Could not verify existing visitor passes.");
 if(existing.data?.length)return result("answered","An unexpired pass already exists for this phone in your home. Review Visitors before creating another.");
 const target={object_type:"visitor_access",canonical_id:pending?.target?.canonical_id||randomUUID(),label:p.name,estate_id:s.estateId,home_id:s.homeId};
 const state={name:p.name,phone:p.phone,hours:p.hours};
 const workflow=pending?await workflowService.transition(await workflowService.transition(pending,"ready_for_review",{target,unresolved_inputs:[],metadata:{}}),"awaiting_approval"):await workflowService.create({...c.resolvedTurn,capability_key:visitorCreateKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"visitor.create",requestedState:state});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary=visitorCreateSummary(p.name,p.phone,p.hours);
 return {status:"awaiting_confirmation",answer:"Create this visitor pass? "+summary,actions:[{action_type:"approval",label:"Create visitor",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:visitorCreateKey,target_id:target.canonical_id,target_type:target.object_type,label:p.name,title:"Create visitor",summary,command:"visitor.create",confirm_label:"Create visitor",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
function visitorClarification(workflow:OyiWorkflow,missing:"name"|"phone"|"hours"):DomainResult{
 const prompt=missing==="name"?"What is the visitor's name?":missing==="phone"?"What is the visitor's phone number?":"How many hours should the pass remain valid from creation (1–12)?";
 return {status:"draft",answer:prompt+" No visitor credential has been created.",actions:[],presentation_policy:{...resultPresentation("text"),primary:"clarification",allowed_supporting_blocks:["text","clarification"]},metadata:{workflow_id:workflow.workflow_id,missing_input:missing,expires_at:workflow.expires_at}};
}
export async function continueVisitorClarification(c:CapabilityContext,workflow:OyiWorkflow):Promise<DomainResult|null>{
 if(workflow.capability_key!==visitorCreateKey||workflow.operation!=="visitor.create"||workflow.status!=="awaiting_clarification")return null;
 const s=scope(c);
 if(!s||workflow.actor_id!==s.actorId||workflow.surface!=="consumer"||workflow.target?.home_id!==s.homeId||workflow.target?.estate_id!==s.estateId||workflow.thread_id!==(c.input.thread_id||c.resolvedTurn.thread_id)||!workflow.expires_at||!(Date.parse(workflow.expires_at)>Date.now()))return result("permission_restricted","This visitor clarification is no longer valid in your active home.");
 try{if(!await authority(s))return result("permission_restricted","Your current visitor creation permission could not be verified.");}catch{return result("unavailable","Visitor permission evidence could not be retrieved.");}
 const fields=workflow.metadata.visitor_fields as VisitorDraftFields|undefined;
 if(!fields||typeof fields!=="object")return result("unavailable","The visitor draft is unavailable. Start a new request.");
 const missing=visitorDraftMissing(fields);
 if(!missing||workflow.unresolved_inputs[0]!==missing)return result("unavailable","The visitor draft is inconsistent. Start a new request.");
 const message=String(c.input.message||"").trim();
 if(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:show|list|check|what|why|how|when|who|is|are|can|could|would|turn|switch|buy|pay|send|create|report|open|close|cancel|confirm|yes|no|continue|resume|delete|approve|reject)\b/i.test(message))return null;
 const supplied=visitorDraftInput(missing,message);
 if(!supplied)return visitorClarification(workflow,missing);
 return draft(c,workflow,{...fields,...supplied});
}

export function visitorDecisionLabel(operation:string){return operation==="visitor.extend"?"Extend visitor pass":operation==="visitor.revoke"?"Revoke visitor pass":operation==="visitor.deny"?"Deny visitor":"Approve visitor";}
export function visitorApprovalSummary(name:string,operation="visitor.approve",state?:Record<string,any>){if(operation==="visitor.extend")return "Extend the pass for "+name+" by "+String(state?.hours)+" hour(s), from "+String(state?.expected_expires_at)+" to "+String(state?.new_expires_at)+" (UTC). Access status stays unchanged; no physical entry is recorded.";return visitorDecisionLabel(operation)+" for "+name+". "+(operation==="visitor.approve"?"This changes access authorization; it does not open a gate or record physical entry.":"This prevents future authorized use of the pass. It does not record physical entry or exit.");}
export function visitorDecisionStates(operation:string){return operation==="visitor.revoke"||operation==="visitor.extend"?["active","pending","approved"]:["active","pending"];}
export function visitorDecisionStatus(operation:string){return operation==="visitor.approve"?"approved":"denied";}
function isVisitorDecision(operation:string){return ["visitor.approve","visitor.deny","visitor.revoke","visitor.extend"].includes(operation);}
export function chooseVisitorApproval(rows:Record<string,any>[],name:string,now=Date.now(),operation="visitor.approve"){
 const matches=rows.filter(row=>String(row.visitor_name||"").trim().toLowerCase()===name.trim().toLowerCase()&&visitorDecisionStates(operation).includes(row.status)&&Date.parse(row.expires_at)>now);
 return matches.length===1?matches[0]:null;
}
async function approvalDraft(c:CapabilityContext):Promise<DomainResult>{
 const s=scope(c),decision=parseVisitorDecision(c.input.message);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 if(!decision)return result("answered","Specify the exact visitor name and requested access change. No access changed.");
 const {name,operation}=decision;
 try{if(!await authority(s,"visitors.manage"))return result("permission_restricted","Visitor management permission is required.");}catch{return result("unavailable","Visitor permission could not be verified.");}
 const {data,error}=await supabaseAdmin.from("visitor_access").select("id,visitor_name,status,expires_at,created_at").eq("estate_id",s.estateId).eq("home_id",s.homeId).or(`created_by.eq.${s.actorId},resident_id.eq.${s.actorId}`).in("status",visitorDecisionStates(operation)).gt("expires_at",new Date().toISOString()).limit(501);
 if(error||!data||data.length>500)return result("unavailable","Could not verify eligible visitor passes.");
 const row=chooseVisitorApproval(data,name,Date.now(),operation);
 if(!row)return result("answered","I need one unique, unexpired visitor pass eligible for that change. Review Visitors. No access changed.");
 const extension=operation==="visitor.extend"?visitorExtendedExpiry({estate_id:s.estateId,home_id:s.homeId,visitor_name:String(row.visitor_name),status:row.status,expires_at:row.expires_at,created_at:row.created_at},decision.hours??0):null;
 if(operation==="visitor.extend"&&!extension)return result("answered","This extension exceeds the 12-hour total validity limit or the pass is no longer eligible. No access changed.");
 const state={status:operation==="visitor.extend"?row.status:visitorDecisionStatus(operation),expected_status:row.status,expected_expires_at:row.expires_at,...(extension?{hours:decision.hours,expected_created_at:row.created_at,new_expires_at:extension}:{})};
 const target={object_type:"visitor_access",canonical_id:String(row.id),label:String(row.visitor_name),estate_id:s.estateId,home_id:s.homeId};
 const workflow=await workflowService.create({...c.resolvedTurn,capability_key:visitorApprovalKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Math.min(Date.now()+600000,Date.parse(row.expires_at))).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:operation,requestedState:state});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary=visitorApprovalSummary(target.label,operation,state),label=visitorDecisionLabel(operation);
 return {status:"awaiting_confirmation",answer:summary+" Confirm this change?",actions:[{action_type:"approval",label,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:visitorApprovalKey,target_id:target.canonical_id,target_type:target.object_type,label:target.label,title:label,summary,command:operation,confirm_label:label,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
function validApproval(a:OyiAction,s:Scope){
 const p=a.requested_state as Record<string,any>|null;
 return a.actor_id===s.actorId&&a.target.home_id===s.homeId&&a.target.estate_id===s.estateId&&a.target.object_type==="visitor_access"&&isVisitorDecision(a.requested_operation)&&a.capability_key===visitorApprovalKey&&Boolean(a.approved_at)&&p&&(a.requested_operation==="visitor.extend"?p.status===p.expected_status&&typeof p.new_expires_at==="string"&&visitorExtendedExpiry({estate_id:s.estateId,home_id:s.homeId,visitor_name:a.target.label||"",status:p.expected_status,expires_at:p.expected_expires_at,created_at:p.expected_created_at},p.hours)===p.new_expires_at:p.status===visitorDecisionStatus(a.requested_operation))&&visitorDecisionStates(a.requested_operation).includes(p.expected_status)&&typeof p.expected_expires_at==="string"&&Date.parse(p.expected_expires_at)>Date.now()?p:null;
}
async function readApprovalTarget(a:OyiAction,s:Scope){
 return supabaseAdmin.from("visitor_access").select("id,visitor_name,status,expires_at,created_at").eq("id",a.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).or(`created_by.eq.${s.actorId},resident_id.eq.${s.actorId}`).maybeSingle();
}
export function buildConsumerVisitorApprovalCapability():CapabilityModule{
 return {key:visitorApprovalKey,domain:"visitors",rolloutStatus:"enabled",operations:["visitor.approve","visitor.deny","visitor.revoke","visitor.extend"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["visitors.manage"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:f=>f.domain==="visitors"&&isVisitorDecision(f.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:approvalDraft};
}
function validAction(a:OyiAction,s:Scope){
 const p=a.requested_state as {name?:unknown;phone?:unknown;hours?:unknown}|null;
 return a.actor_id===s.actorId&&a.target.home_id===s.homeId&&a.target.estate_id===s.estateId&&a.target.object_type==="visitor_access"&&a.requested_operation==="visitor.create"&&a.capability_key===visitorCreateKey&&Boolean(a.approved_at)&&/^[0-9a-f-]{36}$/i.test(a.target.canonical_id)&&p&&typeof p.name==="string"&&p.name===a.target.label&&p.name.length<=80&&typeof p.phone==="string"&&/^\+?\d{7,15}$/.test(p.phone)&&typeof p.hours==="number"&&Number.isInteger(p.hours)&&p.hours>=1&&p.hours<=12?p as {name:string;phone:string;hours:number}:null;
}
export class ConsumerVisitorCreateAdapter implements OyiDomainActionAdapter{
 domain="visitors";
 constructor(private context:CanonicalConversationRequestContext){}
 async execute(a:OyiAction):Promise<DomainActionAdapterExecution>{
  if(isVisitorDecision(a.requested_operation)){
   const s=scope(this.context),p=s?validApproval(a,s):null;
   if(!s||!p||a.status!=="sent")return {status:"provider_rejected",safe_error:{message:"Visitor approval authority mismatch."}};
   try{
    const auth=await authority(s,"visitors.manage");if(!auth)return {status:"provider_rejected",safe_error:{message:"Current visitor management permission denied."}};
    const {data,error}=await readApprovalTarget(a,s);
    if(error)return {status:"unobservable",safe_error:{message:"Could not verify visitor status."}};
    if(!data||data.visitor_name!==a.target.label||data.status!==p.expected_status||data.expires_at!==p.expected_expires_at)return {status:"provider_rejected",safe_error:{message:"Visitor details changed. Review Visitors before trying again."}};
    if(a.requested_operation==="visitor.extend"){
     const outcome=await extendVisitorAccessExpiry(a.target.canonical_id,{estate_id:s.estateId,home_id:s.homeId,visitor_name:a.target.label!,status:p.expected_status,expires_at:p.expected_expires_at,created_at:p.expected_created_at},p.hours);
     if(outcome.code==="conflict"||outcome.code==="not_found")return {status:"provider_rejected",safe_error:{message:"The reviewed pass changed or is no longer eligible."}};
     if(outcome.code!=="applied")return {status:"unobservable",safe_error:{message:"Extension could not be verified."}};
     await emitAuditEvent({actorId:s.actorId,actorRole:auth.actor.role,actorEmail:auth.actor.email||"",action:"visitor.updated",resourceType:"visitor",resourceId:a.target.canonical_id,estateId:s.estateId,homeId:s.homeId,status:"success",metadata:{source:"oyi_conversation",operation:"visitor.extend",expires_at:p.new_expires_at}} as any);
     return {status:"provider_accepted",result:{visitor_id:a.target.canonical_id,expires_at:p.new_expires_at}};
    }
    let code=200,ok=false;
    const req={user:auth.actor,oisContext:auth.context,body:{},params:{id:a.target.canonical_id}} as unknown as Request;
    const res={status(n:number){code=n;return this;},json(body:any){ok=body?.ok===true&&body?.visitor?.id===a.target.canonical_id;return this;}} as unknown as Response;
    await (a.requested_operation==="visitor.approve"?approveGovernedVisitor:denyGovernedVisitor)(req,res,{estate_id:s.estateId,home_id:s.homeId,visitor_name:a.target.label!,status:p.expected_status,expires_at:p.expected_expires_at});
    if(code>=200&&code<300&&ok){
     await emitAuditEvent({actorId:s.actorId,actorRole:auth.actor.role,actorEmail:auth.actor.email||"",action:a.requested_operation==="visitor.approve"?"visitor.approved":"visitor.denied",resourceType:"visitor",resourceId:a.target.canonical_id,estateId:s.estateId,homeId:s.homeId,status:"success",metadata:{source:"oyi_conversation"}} as any);
     return {status:"provider_accepted",result:{visitor_id:a.target.canonical_id}};
    }
    return {status:"unobservable",safe_error:{message:"Visitor access change result uncertain. Review Visitors before retrying."}};
   }catch{return {status:"unobservable",safe_error:{message:"Visitor access change result uncertain. Review Visitors before retrying."}};}
  }
  const s=scope(this.context),p=s?validAction(a,s):null;
  if(!s||!p||a.status!=="sent")return {status:"provider_rejected",safe_error:{message:"Visitor authority or approval mismatch."}};
  try{
   const auth=await authority(s);if(!auth)return {status:"provider_rejected",safe_error:{message:"Current visitor permission denied."}};
   const existing=await supabaseAdmin.from("visitor_access").select("id").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("created_by",s.actorId).eq("visitor_phone",p.phone).in("status",["active","pending","approved"]).gt("expires_at",new Date().toISOString()).limit(1);
   if(existing.error)return {status:"unobservable",safe_error:{message:"Could not verify existing passes."}};
   if(existing.data?.length&&existing.data[0].id!==a.target.canonical_id)return {status:"provider_rejected",safe_error:{message:"An active pass already exists for this visitor phone."}};
   if(existing.data?.[0]?.id===a.target.canonical_id)return {status:"provider_accepted",result:{visitor_id:a.target.canonical_id}};
   let code=200,ok=false;
   const req={user:auth.actor,oisContext:auth.context,body:{name:p.name,phone:p.phone,expires_hours:p.hours,navigation_mode:"code"},params:{}} as unknown as Request;
   const res={status(n:number){code=n;return this;},json(body:any){ok=body?.ok===true&&body?.visitor?.id===a.target.canonical_id;return this;}} as unknown as Response;
   await createGovernedVisitor(req,res,a.target.canonical_id);
   // Even a failure after insertion (notification, QR) must not trigger a duplicate retry.
   if(code>=200&&code<300&&ok){
    await emitAuditEvent({actorId:s.actorId,actorRole:auth.actor.role,actorEmail:auth.actor.email||"",action:"visitor.created",resourceType:"visitor",resourceId:a.target.canonical_id,estateId:s.estateId,homeId:s.homeId,status:"success",metadata:{source:"oyi_conversation"}} as any);
    return {status:"provider_accepted",result:{visitor_id:a.target.canonical_id}};
   }
   return {status:"unobservable",safe_error:{message:"Creation result uncertain. Review Visitors before retrying."}};
  }catch{return {status:"unobservable",safe_error:{message:"Creation result uncertain. Review Visitors before retrying."}};}
 }
 async verify(a:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
  if(isVisitorDecision(a.requested_operation)){
   const s=scope(this.context),p=s?validApproval(a,s):null;
   if(!s||!p)return {status:"unobservable"};
   const {data,error}=await readApprovalTarget(a,s);
   if(error||!data||data.visitor_name!==a.target.label||data.status!==p.status||Date.parse(data.expires_at)!==Date.parse(a.requested_operation==="visitor.extend"?p.new_expires_at:p.expected_expires_at)||(a.requested_operation==="visitor.extend"&&Date.parse(data.created_at)!==Date.parse(p.expected_created_at)))return {status:"unobservable",result:execution.result};
   return {status:"confirmed",result:{visitor_id:data.id,status:data.status,expires_at:data.expires_at},evidence:[{type:"visitor_decision_verified"}]};
  }
  const s=scope(this.context),p=s?validAction(a,s):null;
  if(!s||!p)return {status:"unobservable"};
  const {data,error}=await supabaseAdmin.from("visitor_access").select("id,visitor_name,visitor_phone,status,expires_at,access_code").eq("id",a.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("created_by",s.actorId).maybeSingle();
  if(error||!data||data.visitor_name!==p.name||data.visitor_phone!==p.phone||data.status!=="active"||!data.access_code||!(Date.parse(data.expires_at)>Date.now()))return {status:"unobservable",result:execution.result};
  return {status:"confirmed",result:{visitor_id:data.id,status:data.status,expires_at:data.expires_at},evidence:[{type:"visitor_record_verified"}]};
 }
}
export function buildConsumerVisitorCreateCapability():CapabilityModule{
 return {key:visitorCreateKey,domain:"visitors",rolloutStatus:"enabled",operations:["visitor.create"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["visitors.create"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:f=>f.domain==="visitors"&&f.operation==="visitor.create",resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
