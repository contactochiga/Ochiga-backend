import { parseContextualMessageReply } from "../interpretation/SemanticFrameParser";
import { loadThreadResultSetContext } from "../context/resultSetContext";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { executeGovernedDirectMessage, facilityContactIds } from "../../controllers/messagesController";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
import { randomUUID } from "crypto";

export const messageSendKey="messages.send";
function scope(context:CanonicalConversationRequestContext){
 const actorId=context.actor?.id,estateId=context.oisContext?.estate_id,homeId=context.oisContext?.home_id;
 return context.input.surface==="consumer"&&actorId&&context.oisContext?.actor_id===actorId&&estateId&&homeId?{actorId,estateId,homeId}:null;
}
const result=(status:DomainResult["status"],answer:string):DomainResult=>({status,answer,presentation_policy:resultPresentation("text")});
export function parseDirectMessage(text:string){
 const match=text.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"").match(/^(?:send (?:a )?message to|message)\s+([^:\n]{1,120}):\s*([\s\S]{1,2000})$/i);
 return match&&match[1].trim()&&match[2].trim()?{recipient:match[1].trim(),body:match[2].trim()}:null;
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
 const s=scope(context),parsed=parseDirectMessage(context.input.message||""),reply=parseContextualMessageReply(context.input.message||"");
 if(!s||context.resolvedTurn.scope.home_id!==s.homeId||context.resolvedTurn.scope.estate_id!==s.estateId)return result("permission_restricted","Select an authorized home first.");
 if(!parsed&&!reply)return result("answered","Specify the recipient and message, for example: Send a message to Jane: I will be home soon. Nothing has been sent.");
 try{
  const home=await supabaseAdmin.from("homes").select("id").eq("id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
  const members=await supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",s.homeId).eq("status","active").limit(201);
  if(home.error||members.error)return result("unavailable","I cannot verify the resident directory.");
  if(!home.data||!members.data?.some(m=>m.user_id===s.actorId))return result("permission_restricted","Active home membership could not be verified.");
  if(members.data.length>200)return result("answered","Use Messages to select the recipient in this large household.");
  const householdIds=new Set(members.data.map(m=>String(m.user_id)).filter(id=>id!==s.actorId));
  // Only existing active direct conversations can be used; no implicit thread creation.
  const actorThreads=await supabaseAdmin.from("dm_thread_members").select("thread_id").eq("user_id",s.actorId).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("is_active",true).limit(201);
  if(actorThreads.error)return result("unavailable","Conversation records are unavailable.");
  if((actorThreads.data||[]).length>200)return result("answered","Use Messages to select a conversation.");
  const threadIds=(actorThreads.data||[]).map(row=>row.thread_id);
  const direct=threadIds.length?await supabaseAdmin.from("dm_threads").select("user_a_id,user_b_id").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("kind","direct").eq("is_archived",false).in("id",threadIds):{data:[],error:null};
  if(direct.error)return result("unavailable","Conversation records are unavailable.");
  const candidates=Array.from(new Set((direct.data||[]).filter(row=>row.user_a_id===s.actorId||row.user_b_id===s.actorId).map(row=>String(row.user_a_id===s.actorId?row.user_b_id:row.user_a_id)).filter(id=>id&&id!==s.actorId&&!householdIds.has(id))));
  const contacts=await facilityContactIds(s.estateId,candidates);
  const ids=Array.from(new Set([...householdIds,...contacts]));
  if(!ids.length)return result("answered","No authorized messaging recipient was found.");
  const peers=await supabaseAdmin.from("users").select("id,username,full_name").eq("estate_id",s.estateId).in("id",ids);
  if(peers.error)return result("unavailable","Recipient records are unavailable.");
  let referencedThread:string|null=null, referencedPeer:string|null=null;
  if(reply){
   const conversationId=context.input.thread_id;
   if(!conversationId)return result("answered","First show your recent messages in this conversation.");
   const owned=await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",conversationId).eq("user_id",s.actorId).eq("surface","consumer").eq("estate_id",s.estateId).eq("home_id",s.homeId).maybeSingle();
   if(owned.error||!owned.data)return result("permission_restricted","Conversation scope could not be verified.");
   const active=await loadThreadResultSetContext(conversationId);
   if(active?.domain!=="messages"||active.source_thread_id!==conversationId||!Number.isFinite(Date.parse(active.created_at))||Date.now()-Date.parse(active.created_at)>600000)return result("answered","Show your recent messages again before replying.");
   const ordinal=["first","second","third","fourth","fifth"].indexOf(reply.reference);
   const ref=ordinal>=0?active.object_refs[ordinal]:active.selected_object_ref||(active.object_refs.length===1?active.object_refs[0]:null);
   if(!ref||ref.object_type!=="direct_message")return result("answered","Select exactly one incoming message before replying.");
   const original=await supabaseAdmin.from("dm_messages").select("id,thread_id,sender_id").eq("id",ref.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("is_hidden",false).neq("sender_id",s.actorId).maybeSingle();
   if(original.error||!original.data)return result("unavailable","That message is no longer available.");
   referencedThread=String(original.data.thread_id);referencedPeer=String(original.data.sender_id);
  }
  const name=parsed?.recipient.toLowerCase();
  const matches=(peers.data||[]).filter(p=>reply?String(p.id)===referencedPeer:[p.username,p.full_name].some(n=>String(n||"").trim().toLowerCase()===name));
  if(matches.length!==1)return result("answered","I could not identify exactly one authorized recipient with that name. Use Messages to select the recipient.");
  const peer=matches[0],pair=[s.actorId,peer.id].sort();
  const threads=await supabaseAdmin.from("dm_threads").select("id").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("kind","direct").eq("is_archived",false).eq("user_a_id",pair[0]).eq("user_b_id",pair[1]).limit(2);
  if(threads.error)return result("unavailable","Conversation records are unavailable.");
  if(threads.data?.length!==1)return result("answered","Open Messages and start a conversation with this recipient first. Nothing has been sent.");
  const threadId=String(threads.data[0].id);
  if(reply&&threadId!==referencedThread)return result("permission_restricted","The referenced conversation is no longer available.");
  const threadMembers=await supabaseAdmin.from("dm_thread_members").select("user_id,muted_until").eq("thread_id",threadId).eq("home_id",s.homeId).eq("estate_id",s.estateId).eq("is_active",true);
  if(threadMembers.error)return result("unavailable","Conversation membership could not be verified.");
  if(threadMembers.data?.length!==2||!threadMembers.data.some(m=>m.user_id===peer.id)||!threadMembers.data.some(m=>m.user_id===s.actorId&&(!m.muted_until||Date.parse(m.muted_until)<=Date.now())))return result("permission_restricted","This conversation is not currently available.");
  const target={object_type:"message_thread",canonical_id:threadId,label:String(peer.full_name||peer.username),estate_id:s.estateId,home_id:s.homeId};
  const body=reply?.body||parsed?.body||"";
  const state={peer_id:peer.id,body,message_id:randomUUID()};
  const workflow=await workflowService.create({...context.resolvedTurn,capability_key:messageSendKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:messageSendKey,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
  await workflowService.attachAction(workflow,action.action_id);
  return {status:"awaiting_confirmation",answer:"Send this message to "+target.label+"? "+body,actions:[{action_type:"approval",label:"Send message",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:messageSendKey,target_id:threadId,target_type:target.object_type,label:target.label,title:"Send message",summary:body,command:messageSendKey,confirm_label:"Send message",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
 }catch{return result("unavailable","I could not safely prepare the message. Nothing was sent.");}
}
export class MessageSendAdapter implements OyiDomainActionAdapter{
 domain="messages";
 constructor(private context:CanonicalConversationRequestContext){}
 private valid(action:OyiAction){
  const s=scope(this.context),state=action.requested_state as any;
  return s&&action.actor_id===s.actorId&&action.capability_key===messageSendKey&&action.requested_operation===messageSendKey&&action.approved_at&&action.target.object_type==="message_thread"&&action.target.home_id===s.homeId&&action.target.estate_id===s.estateId&&typeof state?.body==="string"&&state.body.trim()&&state.body.length<=2000&&typeof state.peer_id==="string"&&/^[0-9a-f-]{36}$/i.test(state.message_id)?s:null;
 }
 async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
  const s=this.valid(action),state=action.requested_state as any;
  if(!s||action.status!=="sent")return {status:"provider_rejected",safe_error:{message:"Message authorization mismatch."}};
  try{
   const msg=await executeGovernedDirectMessage({...s,threadId:action.target.canonical_id,peerId:state.peer_id,body:state.body,messageId:state.message_id});
   return msg?.id===state.message_id?{status:"provider_accepted",result:{message_id:msg.id}}:{status:"unobservable"};
  }catch(e:any){return [400,403,409].includes(e?.statusCode)?{status:"provider_rejected",safe_error:{message:"Conversation is no longer authorized."}}:{status:"unobservable",safe_error:{message:"Message persistence or delivery is uncertain. Check Messages before retrying."}};}
 }
 async verify(action:OyiAction):Promise<DomainActionAdapterExecution>{
  const s=this.valid(action),state=action.requested_state as any;
  if(!s)return {status:"unobservable"};
  try{
   const row=await supabaseAdmin.from("dm_messages").select("id,body").eq("id",state.message_id).eq("thread_id",action.target.canonical_id).eq("sender_id",s.actorId).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("is_hidden",false).maybeSingle();
   if(row.error || !row.data || row.data.id!==state.message_id || row.data.body!==state.body)return {status:"unobservable"};
   return {status:"confirmed",result:{message_id:row.data.id},evidence:[{type:"message_persistence_verified"}]};
  }catch{return {status:"unobservable"};}
 }
}
export function buildMessageSendCapability():CapabilityModule{
 return {key:messageSendKey,domain:"messages",rolloutStatus:"enabled",operations:[messageSendKey],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["community.write"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"hidden",allow_internal_ids:false},supports:frame=>frame.domain==="messages"&&String(frame.operation)===messageSendKey,resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
