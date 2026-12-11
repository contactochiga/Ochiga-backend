import type {Request,Response} from "express";
import type {CapabilityContext,CapabilityModule} from "../contracts/capability";
import type {DomainResult} from "../contracts/domainResult";
import type {OyiAction} from "../contracts/action";
import type {CanonicalConversationRequestContext} from "../contracts/conversation";
import type {OyiDomainActionAdapter,DomainActionAdapterExecution} from "../actions/ActionService";
import {supabaseAdmin} from "../../supabase/supabaseClient";
import {hasPermission,permissionsForRole,emitAuditEvent} from "../../core/foundation";
import {householdDeniedPermissions} from "../../core/foundation/householdPermissions";
import {resolveOisContext} from "../../services/context/contextResolutionService";
import type {AuthUser} from "../../middleware/auth";
import {createGovernedCommunityPost,governedCommunityTextMatches} from "../../controllers/communityController";
import {workflowService,actionService} from "../workflows/defaultWorkflowActionServices";
import {resultPresentation} from "./ReadCapabilityModules";
import {parseCommunityPublish} from "../interpretation/communityMutation";
import {randomUUID} from "crypto";

export const communityPublishKey="community.post.create";
function scope(c:CanonicalConversationRequestContext){
 const actorId=c.actor?.id,estateId=c.oisContext?.estate_id,homeId=c.oisContext?.home_id;
 return c.input.surface==="consumer"&&actorId&&c.oisContext?.actor_id===actorId&&estateId&&homeId?{actorId,estateId,homeId}:null;
}
type Scope=NonNullable<ReturnType<typeof scope>>;
async function authority(s:Scope){
 const {data:user,error}=await supabaseAdmin.from("users").select("id,role,email,permission_scopes").eq("id",s.actorId).maybeSingle();
 if(error||!user)return null;
 const home=await supabaseAdmin.from("homes").select("id").eq("id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
 const membership=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("home_id",s.homeId).eq("user_id",s.actorId).maybeSingle();
 const estate=await supabaseAdmin.from("estate_memberships").select("id").eq("estate_id",s.estateId).eq("user_id",s.actorId).eq("status","active").maybeSingle();
 if(home.error||!home.data||membership.error||membership.data?.status!=="active"||estate.error||!estate.data)return null;
 const denied=householdDeniedPermissions(membership.data.permissions,membership.data.status);
 const scopes=Array.isArray(user.permission_scopes)?user.permission_scopes:[];
 const actor={...user,estate_id:s.estateId,home_id:s.homeId,permission_scopes:scopes,household_denied_permissions:denied,permissions:permissionsForRole(user.role,scopes).filter(p=>!denied.includes(p))} as AuthUser;
 const context=await resolveOisContext(actor,{surface:"consumer",estate_id:s.estateId,home_id:s.homeId});
 return context.home_id===s.homeId&&context.estate_id===s.estateId&&hasPermission(actor,"community.write")?{actor,context}:null;
}
const result=(status:DomainResult["status"],answer:string):DomainResult=>({status,answer,presentation_policy:resultPresentation("text")});
export function communityPublishSummary(body:string){return "Publish this resident post to your entire active estate community? "+body;}
async function draft(c:CapabilityContext):Promise<DomainResult>{
 const s=scope(c),parsed=parseCommunityPublish(c.input.message||"");
 if(!s)return result("permission_restricted","Select an authorized home first.");
 if(!parsed)return result("answered","Provide the exact text after 'Post to the community:' (up to 2,000 characters). Nothing was published.");
 try{
  if(!await authority(s))return result("permission_restricted","Community publication permission could not be verified.");
  const target={object_type:"community_post",canonical_id:randomUUID(),label:"Community post",estate_id:s.estateId,home_id:s.homeId};
  const state={title:parsed.title,body:parsed.body,audience:"all_estate",category:"resident"};
  const workflow=await workflowService.create({...c.resolvedTurn,capability_key:communityPublishKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:communityPublishKey,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent publication is already pending.");
  await workflowService.attachAction(workflow,action.action_id);
  const summary=communityPublishSummary(parsed.body);
  return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:"Publish",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:communityPublishKey,target_id:target.canonical_id,target_type:target.object_type,label:target.label,title:"Publish community post",summary,command:communityPublishKey,confirm_label:"Publish",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
 }catch{return result("unavailable","I could not prepare the reviewed post. Nothing was published.");}
}
export class CommunityPublishAdapter implements OyiDomainActionAdapter{
 domain="community";
 constructor(private context:CanonicalConversationRequestContext){}
 private valid(a:OyiAction){
  const s=scope(this.context),p=a.requested_state as any;
  return s&&a.actor_id===s.actorId&&a.capability_key===communityPublishKey&&a.requested_operation===communityPublishKey&&Boolean(a.approved_at)&&a.target.object_type==="community_post"&&a.target.home_id===s.homeId&&a.target.estate_id===s.estateId&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a.target.canonical_id)&&typeof p?.body==="string"&&p.body===p.body.trim()&&p.body.length>0&&p.body.length<=2000&&!p.body.startsWith("__OYI_POST_V1__:")&&p.title===p.body.slice(0,80).trim()&&p.audience==="all_estate"&&p.category==="resident"?{s,p}:null;
 }
 async execute(a:OyiAction):Promise<DomainActionAdapterExecution>{
  const valid=this.valid(a);
  if(!valid||a.status!=="sent")return {status:"provider_rejected",safe_error:{message:"Publication confirmation or scope mismatch."}};
  const {s,p}=valid;
  try{
   const auth=await authority(s);
   if(!auth)return {status:"provider_rejected",safe_error:{message:"Current community publication permission denied."}};
   let code=200,ok=false;
   const req={user:auth.actor,oisContext:auth.context,body:{body:p.body},params:{}} as unknown as Request;
   const res={status(n:number){code=n;return this;},json(row:any){ok=row?.id===a.target.canonical_id;return this;}} as unknown as Response;
   await createGovernedCommunityPost(req,res,a.target.canonical_id);
   if(code>=200&&code<300&&ok){
    await emitAuditEvent({actorId:s.actorId,actorRole:auth.actor.role,actorEmail:auth.actor.email||"",action:"community.post.created",resourceType:"community_post",resourceId:a.target.canonical_id,estateId:s.estateId,homeId:s.homeId,status:"success",metadata:{source:"oyi_conversation"}} as any);
    return {status:"provider_accepted",result:{post_id:a.target.canonical_id}};
   }
   if([400,403,409].includes(code))return {status:"provider_rejected",safe_error:{message:"Publication no longer authorized or reviewed identity changed."}};
   return {status:"unobservable",safe_error:{message:"Publication persistence is uncertain. Check Community before retrying."}};
  }catch{return {status:"unobservable",safe_error:{message:"Publication persistence is uncertain. Check Community before retrying."}};}
 }
 async verify(a:OyiAction):Promise<DomainActionAdapterExecution>{
  const valid=this.valid(a);if(!valid)return {status:"unobservable"};
  const {s,p}=valid;
  try{
   const {data,error}=await supabaseAdmin.from("community_posts").select("*").eq("id",a.target.canonical_id).eq("estate_id",s.estateId).eq("author_id",s.actorId).maybeSingle();
   if(error||!governedCommunityTextMatches(data,{postId:a.target.canonical_id,actorId:s.actorId,estateId:s.estateId,title:p.title,body:p.body}))return {status:"unobservable"};
   return {status:"confirmed",result:{post_id:a.target.canonical_id},evidence:[{type:"community_publication_persistence_verified"}]};
  }catch{return {status:"unobservable"};}
 }
}
export function buildCommunityPublishCapability():CapabilityModule{
 return {key:communityPublishKey,domain:"community",rolloutStatus:"enabled",operations:[communityPublishKey],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["community.write"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"hidden",allow_internal_ids:false},supports:f=>f.domain==="community"&&f.operation===communityPublishKey,resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
