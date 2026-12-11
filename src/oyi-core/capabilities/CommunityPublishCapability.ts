import type {Request,Response} from "express";
import type {CapabilityContext,CapabilityModule} from "../contracts/capability";
import type {DomainResult} from "../contracts/domainResult";
import type {OyiAction} from "../contracts/action";
import type {CanonicalTarget} from "../contracts/target";
import type {CanonicalConversationRequestContext} from "../contracts/conversation";
import type {OyiDomainActionAdapter,DomainActionAdapterExecution} from "../actions/ActionService";
import {supabaseAdmin} from "../../supabase/supabaseClient";
import {hasPermission,permissionsForRole,emitAuditEvent} from "../../core/foundation";
import {householdDeniedPermissions} from "../../core/foundation/householdPermissions";
import {resolveOisContext} from "../../services/context/contextResolutionService";
import type {AuthUser} from "../../middleware/auth";
import {createGovernedCommunityPost,governedCommunityTextMatches,createGovernedCommunityComment,loadGovernedCommunityTarget,communityTargetSnapshot,reactToPost} from "../../controllers/communityController";
import {workflowService,actionService} from "../workflows/defaultWorkflowActionServices";
import {resultPresentation} from "./ReadCapabilityModules";
import {parseCommunityPublish,parseCommunityInteraction} from "../interpretation/communityMutation";
import {loadThreadResultSetContext} from "../context/resultSetContext";
import {resolveFollowUpReference} from "../interpretation/followUpResolver";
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
export function communityInteractionLabel(operation:string){return operation==="community.comment.create"?"Reply":operation==="community.reaction.like"?"Like":"Publish";}
export function communityPublishSummary(body:string,operation:string=communityPublishKey,label="Community post"){return operation==="community.comment.create"?"Reply to "+label+"? "+body:operation==="community.reaction.like"?"Like "+label+"?":"Publish this resident post to your entire active estate community? "+body;}
async function draft(c:CapabilityContext):Promise<DomainResult>{
 const s=scope(c),parsed=parseCommunityPublish(c.input.message||"");
 if(!s)return result("permission_restricted","Select an authorized home first.");
 const interaction=parseCommunityInteraction(c.input.message||"");
 if(!parsed&&!interaction)return result("answered","Provide the exact text after 'Post to the community:' (up to 2,000 characters). Nothing was published.");
 try{
  if(!await authority(s))return result("permission_restricted","Community publication permission could not be verified.");
  let target:CanonicalTarget & {label:string}={object_type:"community_post",canonical_id:randomUUID(),label:"Community post",estate_id:s.estateId,home_id:s.homeId};
  let state:Record<string,unknown>,operation:string=communityPublishKey;
  if(interaction){
   if(interaction.operation==="community.comment.create"&&!interaction.body)return result("answered","Provide the exact reply after the colon.");
   const threadId=c.input.thread_id;
   if(!threadId)return result("answered","First select or show the community post in this conversation.");
   const owned=await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",threadId).eq("user_id",s.actorId).eq("surface","consumer").eq("estate_id",s.estateId).eq("home_id",s.homeId).maybeSingle();
   if(owned.error||!owned.data)return result("permission_restricted","This conversation scope could not be verified.");
   const active=await loadThreadResultSetContext(threadId);
   if(active?.domain!=="community")return result("answered","First show the community post in this conversation.");
   const ordinal=/\b(first|second|third)\b/i.exec(interaction.reference)?.[1]?.toLowerCase();
   const resolution=resolveFollowUpReference(active,ordinal==="first"||ordinal==="second"||ordinal==="third"?{type:"ordinal",ordinal}:{type:"pronoun"});
   if(resolution.status!=="resolved"||resolution.ref.object_type!=="community_post")return result("answered","Please select exactly one community post before continuing.");
   const post=await loadGovernedCommunityTarget(s.estateId,resolution.ref.canonical_id);
   if(!post)return result("unavailable","That community post is no longer available.");
   target={...target,canonical_id:String(post.id),label:String(post.title||"Community post")};
   operation=interaction.operation;
   state={body:interaction.body,snapshot:communityTargetSnapshot(post),comment_id:interaction.operation==="community.comment.create"?randomUUID():null};
  }else{
   if(!parsed)return result("answered","Provide the publication text.");
   state={title:parsed.title,body:parsed.body,audience:"all_estate",category:"resident"};
  }
  const workflow=await workflowService.create({...c.resolvedTurn,capability_key:communityPublishKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:operation,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent publication is already pending.");
  await workflowService.attachAction(workflow,action.action_id);
  const summary=communityPublishSummary(String(state.body||""),operation,target.label);
  const label=communityInteractionLabel(operation);
  return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:communityPublishKey,target_id:target.canonical_id,target_type:target.object_type,label:target.label,title:label+" community post",summary,command:operation,confirm_label:label,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
 }catch{return result("unavailable","I could not prepare the reviewed post. Nothing was published.");}
}
export class CommunityPublishAdapter implements OyiDomainActionAdapter{
 domain="community";
 constructor(private context:CanonicalConversationRequestContext){}
 private valid(a:OyiAction){
  const s=scope(this.context),p=a.requested_state as any;
  return s&&a.actor_id===s.actorId&&a.capability_key===communityPublishKey&&[communityPublishKey,"community.comment.create","community.reaction.like"].includes(a.requested_operation)&&Boolean(a.approved_at)&&a.target.object_type==="community_post"&&a.target.home_id===s.homeId&&a.target.estate_id===s.estateId&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a.target.canonical_id)&&(a.requested_operation!==communityPublishKey?typeof p?.snapshot==="string"&&(a.requested_operation==="community.reaction.like"||typeof p.body==="string"&&p.body.trim()&&p.body.length<=2000&&/^[0-9a-f-]{36}$/i.test(p.comment_id)):typeof p?.body==="string"&&p.body===p.body.trim()&&p.body.length>0&&p.body.length<=2000&&!p.body.startsWith("__OYI_POST_V1__:")&&p.title===p.body.slice(0,80).trim()&&p.audience==="all_estate"&&p.category==="resident")?{s,p}:null;
 }
 async execute(a:OyiAction):Promise<DomainActionAdapterExecution>{
  const valid=this.valid(a);
  if(!valid||a.status!=="sent")return {status:"provider_rejected",safe_error:{message:"Publication confirmation or scope mismatch."}};
  const {s,p}=valid;
  try{
   const auth=await authority(s);
   if(!auth)return {status:"provider_rejected",safe_error:{message:"Current community publication permission denied."}};
   let code=200,ok=false;
   const req={user:auth.actor,oisContext:auth.context,body:{body:p.body,content:p.body,type:"like"},params:{postId:a.target.canonical_id}} as unknown as Request;
   const res={status(n:number){code=n;return this;},json(row:any){ok=a.requested_operation==="community.comment.create"?row?.id===p.comment_id:a.requested_operation==="community.reaction.like"?Boolean(row?.id&&!row?.fallback):row?.id===a.target.canonical_id;return this;}} as unknown as Response;
   if(a.requested_operation===communityPublishKey)await createGovernedCommunityPost(req,res,a.target.canonical_id);
   else{
    const post=await loadGovernedCommunityTarget(s.estateId,a.target.canonical_id);
    if(!post||communityTargetSnapshot(post)!==p.snapshot)return {status:"provider_rejected",safe_error:{message:"Reviewed post changed."}};
    if(a.requested_operation==="community.comment.create")await createGovernedCommunityComment(req,res,p.comment_id,p.snapshot);
    else await reactToPost(req,res);
   }
   if(code>=200&&code<300&&ok){
    await emitAuditEvent({actorId:s.actorId,actorRole:auth.actor.role,actorEmail:auth.actor.email||"",action:a.requested_operation==="community.comment.create"?"community.comment.created":a.requested_operation==="community.reaction.like"?"community.post.updated":"community.post.created",resourceType:"community_post",resourceId:a.target.canonical_id,estateId:s.estateId,homeId:s.homeId,status:"success",metadata:{source:"oyi_conversation"}} as any);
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
   if(a.requested_operation!==communityPublishKey){
    const post=await loadGovernedCommunityTarget(s.estateId,a.target.canonical_id);
    if(!post||communityTargetSnapshot(post)!==p.snapshot)return {status:"unobservable"};
    const q=a.requested_operation==="community.comment.create"?await supabaseAdmin.from("community_comments").select("*").eq("id",p.comment_id).eq("post_id",a.target.canonical_id).eq("user_id",s.actorId).maybeSingle():await supabaseAdmin.from("community_reactions").select("*").eq("post_id",a.target.canonical_id).eq("user_id",s.actorId).maybeSingle();
    if(q.error||!q.data||(a.requested_operation==="community.comment.create"?q.data.content!==p.body||Boolean(q.data.parent_comment_id):q.data.type!=="like"))return {status:"unobservable"};
    return {status:"confirmed",result:{post_id:a.target.canonical_id},evidence:[{type:"community_interaction_persistence_verified"}]};
   }
   const {data,error}=await supabaseAdmin.from("community_posts").select("*").eq("id",a.target.canonical_id).eq("estate_id",s.estateId).eq("author_id",s.actorId).maybeSingle();
   if(error||!governedCommunityTextMatches(data,{postId:a.target.canonical_id,actorId:s.actorId,estateId:s.estateId,title:p.title,body:p.body}))return {status:"unobservable"};
   return {status:"confirmed",result:{post_id:a.target.canonical_id},evidence:[{type:"community_publication_persistence_verified"}]};
  }catch{return {status:"unobservable"};}
 }
}
export function buildCommunityPublishCapability():CapabilityModule{
 return {key:communityPublishKey,domain:"community",rolloutStatus:"enabled",operations:[communityPublishKey,"community.comment.create","community.reaction.like"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["community.write"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"hidden",allow_internal_ids:false},supports:f=>f.domain==="community"&&[communityPublishKey,"community.comment.create","community.reaction.like"].includes(f.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
