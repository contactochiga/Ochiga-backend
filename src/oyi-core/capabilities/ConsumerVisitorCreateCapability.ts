import type { Request, Response } from "express";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { hasPermission, permissionsForRole, emitAuditEvent } from "../../core/foundation";
import { householdDeniedPermissions } from "../../core/foundation/householdPermissions";
import { resolveOisContext } from "../../services/context/contextResolutionService";
import type { AuthUser } from "../../middleware/auth";
import { createGovernedVisitor } from "../../controllers/visitorController";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
import { parseVisitorCreate } from "../interpretation/visitorMutation";
import { randomUUID } from "crypto";

export const visitorCreateKey="visitors.create.confirmed";
function scope(c:CanonicalConversationRequestContext){
 const actorId=c.actor?.id, homeId=c.oisContext?.home_id, estateId=c.oisContext?.estate_id;
 return c.input.surface==="consumer"&&actorId&&c.oisContext?.actor_id===actorId&&homeId&&estateId?{actorId,homeId,estateId}:null;
}
type Scope=NonNullable<ReturnType<typeof scope>>;
async function authority(s:Scope){
 const {data:user,error}=await supabaseAdmin.from("users").select("id,role,email,permission_scopes").eq("id",s.actorId).maybeSingle();
 if(error||!user)return null;
 const {data:membership,error:me}=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("home_id",s.homeId).eq("user_id",s.actorId).maybeSingle();
 if(me||membership?.status!=="active")return null;
 const denied=householdDeniedPermissions(membership.permissions,membership.status);
 const scopes=Array.isArray(user.permission_scopes)?user.permission_scopes:[];
 const actor={...user,estate_id:s.estateId,home_id:s.homeId,permission_scopes:scopes,household_denied_permissions:denied,permissions:permissionsForRole(user.role,scopes).filter(p=>!denied.includes(p))} as AuthUser;
 const context=await resolveOisContext(actor,{surface:"consumer",estate_id:s.estateId,home_id:s.homeId});
 return context.home_id===s.homeId&&context.estate_id===s.estateId&&hasPermission(actor,"visitors.create")?{actor,context}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
export function visitorCreateSummary(name:string,phone:string,hours:number){
 return name+" · phone ending "+phone.slice(-4)+" · active immediately after confirmation for "+hours+" hour(s). This creates a real visitor access credential; it does not send an invitation to the visitor or open a gate.";
}
async function draft(c:CapabilityContext):Promise<DomainResult>{
 const s=scope(c);if(!s)return result("permission_restricted","Select your authorised home first.");
 const p=parseVisitorCreate(c.input.message);
 if(!p)return result("answered","Please provide the visitor name, phone number and immediate validity (1–12 hours), for example: Create a visitor pass for James with phone [number] valid for 2 hours. Scheduled arrivals are not supported here yet. No pass was created.");
 try{if(!await authority(s))return result("permission_restricted","Your current visitor creation permission could not be verified.");}catch{return result("unavailable","Visitor permission evidence could not be retrieved.");}
 // A pending equivalent request must not issue two active credentials.
 const existing=await supabaseAdmin.from("visitor_access").select("id").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("created_by",s.actorId).eq("visitor_phone",p.phone).in("status",["active","pending","approved"]).gt("expires_at",new Date().toISOString()).limit(1);
 if(existing.error)return result("unavailable","Could not verify existing visitor passes.");
 if(existing.data?.length)return result("answered","An unexpired pass already exists for this phone in your home. Review Visitors before creating another.");
 const target={object_type:"visitor_access",canonical_id:randomUUID(),label:p.name,estate_id:s.estateId,home_id:s.homeId};
 const state={name:p.name,phone:p.phone,hours:p.hours};
 const workflow=await workflowService.create({...c.resolvedTurn,capability_key:visitorCreateKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"visitor.create",requestedState:state});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary=visitorCreateSummary(p.name,p.phone,p.hours);
 return {status:"awaiting_confirmation",answer:"Create this visitor pass? "+summary,actions:[{action_type:"approval",label:"Create visitor",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:visitorCreateKey,target_id:target.canonical_id,target_type:target.object_type,label:p.name,title:"Create visitor",summary,command:"visitor.create",confirm_label:"Create visitor",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
function validAction(a:OyiAction,s:Scope){
 const p=a.requested_state as {name?:unknown;phone?:unknown;hours?:unknown}|null;
 return a.actor_id===s.actorId&&a.target.home_id===s.homeId&&a.target.estate_id===s.estateId&&a.target.object_type==="visitor_access"&&a.requested_operation==="visitor.create"&&a.capability_key===visitorCreateKey&&Boolean(a.approved_at)&&/^[0-9a-f-]{36}$/i.test(a.target.canonical_id)&&p&&typeof p.name==="string"&&p.name===a.target.label&&p.name.length<=80&&typeof p.phone==="string"&&/^\+?\d{7,15}$/.test(p.phone)&&typeof p.hours==="number"&&Number.isInteger(p.hours)&&p.hours>=1&&p.hours<=12?p as {name:string;phone:string;hours:number}:null;
}
export class ConsumerVisitorCreateAdapter implements OyiDomainActionAdapter{
 domain="visitors";
 constructor(private context:CanonicalConversationRequestContext){}
 async execute(a:OyiAction):Promise<DomainActionAdapterExecution>{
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
