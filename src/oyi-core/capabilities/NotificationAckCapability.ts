import {createHash} from "crypto";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";

export const notificationAckKey = "notifications.acknowledge";
function scope(context: CanonicalConversationRequestContext) {
  const actorId=context.actor?.id, homeId=context.oisContext?.home_id, estateId=context.oisContext?.estate_id;
  return context.input.surface==="consumer" && actorId && context.oisContext?.actor_id===actorId && homeId && estateId ? {actorId,homeId,estateId}:null;
}
async function membership(s: NonNullable<ReturnType<typeof scope>>) {
  const row=await supabaseAdmin.from("home_memberships").select("id,homes(estate_id)").eq("user_id",s.actorId).eq("home_id",s.homeId).eq("status","active").maybeSingle();
  if(row.error)throw row.error;
  const joined=(row.data as any)?.homes;
  return Boolean(row.data?.id && (Array.isArray(joined)?joined[0]?.estate_id:joined?.estate_id)===s.estateId);
}
const answer=(status:DomainResult["status"],text:string):DomainResult=>({status,answer:text,presentation_policy:resultPresentation("text")});
export function notificationTitleFromRequest(message:string) {
  return message.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"").match(/^mark (?:the )?notification (?:titled )?["“]([^"”]{1,200})["”] as read[.!]?$/i)?.[1]?.trim()||null;
}
export function bulkNotificationRequest(message:string){
 return /^mark all (?:my )?(?:unread )?notifications as read[.!]?$/i.test(message.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,""));
}
function bulkIds(state:any):string[]|null{
 const ids=state?.notification_ids;
 return state?.status==="read"&&Array.isArray(ids)&&ids.length>0&&ids.length<=100&&ids.every((id:unknown)=>typeof id==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))&&new Set(ids).size===ids.length?ids:null;
}
function bulkTargetId(ids:string[]){
 const hash=createHash("sha256").update([...ids].sort().join(",")).digest("hex");
 return hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
  const s=scope(context);
  if(!s||context.resolvedTurn.scope.home_id!==s.homeId||context.resolvedTurn.scope.estate_id!==s.estateId)return answer("permission_restricted","Select an authorized home first.");
  const title=notificationTitleFromRequest(context.input.message||"");
  const bulk=bulkNotificationRequest(context.input.message||"");
  if(!title&&!bulk)return answer("answered",'Specify the exact title, for example: Mark notification "Visitor update" as read. Nothing was changed.');
  try{
    if(!await membership(s))return answer("permission_restricted","Active home membership could not be verified.");
    let target:{object_type:string;canonical_id:string;label:string;home_id:string;estate_id:string};
    let requestedState:Record<string,unknown>;
    if(bulk){
      const batch=await supabaseAdmin.from("notifications").select("id,status").eq("user_id",s.actorId).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("status","unread").order("id",{ascending:true}).limit(101);
      if(batch.error)return answer("unavailable","Notification records are temporarily unavailable.");
      const ids=(batch.data||[]).map(row=>String(row.id));
      if(!ids.length)return answer("answered","No explicitly unread notifications in this home need marking as read. Operational states and other homes are unchanged.");
      if(ids.length>100)return answer("answered","More than 100 unread notifications were found. Use Notifications to manage this inbox.");
      requestedState={status:"read",notification_ids:ids};
      if(!bulkIds(requestedState))return answer("unavailable","I could not verify the notification batch.");
      target={object_type:"notification_batch",canonical_id:bulkTargetId(ids),label:ids.length+" unread notification(s) in this home",home_id:s.homeId,estate_id:s.estateId};
    }else{
    const rows=await supabaseAdmin.from("notifications").select("id,title,status").eq("user_id",s.actorId).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("title",title).limit(2);
    if(rows.error)return answer("unavailable","Notification records are temporarily unavailable.");
    if(rows.data?.length!==1)return answer("answered","I could not identify exactly one notification with that title. Open Notifications to select it.");
    const row=rows.data[0];
    if(row.status==="read")return answer("answered","This notification is already marked as read.");
    if(row.status!==null&&row.status!=="unread")return answer("answered","This notification has a separate operational lifecycle state. Use Notifications to review it.");
    target={object_type:"notification",canonical_id:String(row.id),label:String(row.title),home_id:s.homeId,estate_id:s.estateId};
    requestedState={status:"read",previous_status:row.status};
    }
    const workflow=await workflowService.create({...context.resolvedTurn,capability_key:notificationAckKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
    const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:notificationAckKey,requestedState});
    if(action.workflow_id!==workflow.workflow_id)return answer("unavailable","An equivalent action is already pending.");
    await workflowService.attachAction(workflow,action.action_id);
    return {status:"awaiting_confirmation",answer:"Mark "+target.label+" as read?",actions:[{action_type:"approval",label:"Mark as read",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:notificationAckKey,target_id:target.canonical_id,target_type:target.object_type,label:target.label,title:bulk?"Mark notifications as read":"Mark notification as read",summary:target.label,command:notificationAckKey,confirm_label:"Mark as read",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
  }catch{return answer("unavailable","I could not safely prepare the notification action.");}
}
export class NotificationAckAdapter implements OyiDomainActionAdapter{
  domain="notifications";
  constructor(private context:CanonicalConversationRequestContext){}
  private valid(action:OyiAction){
    const s=scope(this.context);
    return s&&action.actor_id===s.actorId&&action.capability_key===notificationAckKey&&action.requested_operation===notificationAckKey&&(action.target.object_type==="notification"||action.target.object_type==="notification_batch")&&action.target.home_id===s.homeId&&action.target.estate_id===s.estateId&&action.approved_at? s:null;
  }
  async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
    const s=this.valid(action),state=action.requested_state as any;
    const ids=action.target.object_type==="notification_batch"?bulkIds(state):null;
    if(!s||action.status!=="sent"||state?.status!=="read"||(action.target.object_type==="notification_batch"?(!ids||bulkTargetId(ids)!==action.target.canonical_id):![null,"unread"].includes(state.previous_status)))return {status:"provider_rejected",safe_error:{message:"Action authorization or state mismatch."}};
    try{
      if(!await membership(s))return {status:"provider_rejected",safe_error:{message:"Home membership is no longer active."}};
      if(ids){
        const updated=await supabaseAdmin.from("notifications").update({status:"read",updated_at:new Date().toISOString()}).in("id",ids).eq("user_id",s.actorId).eq("home_id",s.homeId).eq("estate_id",s.estateId).eq("status","unread").select("id,status");
        if(updated.error)return {status:"unobservable",safe_error:{message:"Batch read update could not be confirmed."}};
        return {status:"provider_accepted",result:{updated_count:updated.data?.length||0,reviewed_count:ids.length}};
      }
      let q=supabaseAdmin.from("notifications").update({status:"read",updated_at:new Date().toISOString()}).eq("id",action.target.canonical_id).eq("user_id",s.actorId).eq("home_id",s.homeId).eq("estate_id",s.estateId);
      q=state.previous_status===null?q.is("status",null):q.eq("status","unread");
      const result=await q.select("id,status").maybeSingle();
      if(result.error)return {status:"unobservable",safe_error:{message:"Read update could not be confirmed."}};
      if(!result.data)return {status:"provider_rejected",safe_error:{message:"Notification state changed; review it again."}};
      return {status:"provider_accepted",result:{notification_id:result.data.id,status:result.data.status}};
    }catch{return {status:"unobservable",safe_error:{message:"Notification state could not be confirmed."}};}
  }
  async verify(action:OyiAction):Promise<DomainActionAdapterExecution>{
    const s=this.valid(action);
    if(!s)return {status:"unobservable"};
    try{
      if(!await membership(s))return {status:"unobservable"};
      if(action.target.object_type==="notification_batch"){
        const ids=bulkIds(action.requested_state);
        if(!ids||bulkTargetId(ids)!==action.target.canonical_id)return {status:"unobservable"};
        const batch=await supabaseAdmin.from("notifications").select("id,status").in("id",ids).eq("user_id",s.actorId).eq("home_id",s.homeId).eq("estate_id",s.estateId);
        const verified=new Set((batch.data||[]).filter(row=>row.status==="read").map(row=>String(row.id)));
        return !batch.error&&ids.every(id=>verified.has(id))?{status:"confirmed",result:{verified_count:ids.length},evidence:[{type:"notification_batch_read_verified"}]}:{status:"unobservable",safe_error:{message:"Not every reviewed notification could be verified as read. Check Notifications."}};
      }
      const result=await supabaseAdmin.from("notifications").select("id,status").eq("id",action.target.canonical_id).eq("user_id",s.actorId).eq("home_id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
      return !result.error&&result.data?.status==="read"?{status:"confirmed",result:{notification_id:result.data.id,status:"read"},evidence:[{type:"notification_read_verified"}]}:{status:"unobservable"};
    }catch{return {status:"unobservable"};}
  }
}
export function buildNotificationAckCapability():CapabilityModule{
 return {key:notificationAckKey,domain:"notifications",rolloutStatus:"enabled",operations:[notificationAckKey],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["notifications.read"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="notifications"&&String(frame.operation)===notificationAckKey,resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
