import { resolveConsumerAutomationAuthority } from "./consumerAutomationAuthority";
import { NotificationService } from "./NotificationService";

export const CONSUMER_NOTIFICATION_ACTION = "notification.notify";
export function validateConsumerNotificationAction(action: unknown) {
  const deny=(reason:string)=>({ok:false as const,reason});
  if(!action||typeof action!=="object"||Array.isArray(action))return deny("invalid_action");
  const raw=action as Record<string,unknown>;
  if(raw.action_type!=="registered_action"||raw.action_id!==CONSUMER_NOTIFICATION_ACTION||raw.entity_id||raw.assignee)return deny("unsupported_consumer_action");
  const command=raw.command as Record<string,unknown>|null;
  if(!command||typeof command!=="object"||Array.isArray(command)||Object.keys(command).some(key=>!["target","title","message"].includes(key))||command.target!=="self")return deny("personal_recipient_required");
  if(typeof command.title!=="string"||typeof command.message!=="string")return deny("notification_content_required");
  const title=command.title.trim(),message=command.message.trim();
  if(!title||title.length>100||!message||message.length>500)return deny("notification_content_invalid");
  return {ok:true as const,command:{target:"self" as const,title,message}};
}

export async function executeConsumerAutomationNotification(rule:any,action:unknown,featureEnabled:boolean) {
  if(!featureEnabled||rule?.surface!=="consumer"||rule.enabled!==true)return {ok:false,status:"denied",reason:"consumer_notification_disabled"};
  const validation=validateConsumerNotificationAction(action);
  if(!validation.ok)return {ok:false,status:"denied",reason:validation.reason};
  let authority;
  try{authority=await resolveConsumerAutomationAuthority(rule);}catch{return {ok:false,status:"denied",reason:"creator_authority_unavailable"};}
  if(authority.actor.id!==rule.created_by)return {ok:false,status:"denied",reason:"creator_mismatch"};
  try{
    const response=await NotificationService.sendToUser(authority.actor.id,{title:validation.command.title,message:validation.command.message,type:"intelligence",payload:{estate_id:rule.estate_id,home_id:rule.home_id,automation_id:rule.id,automation_origin:true}});
    if(response.error)return {ok:false,status:"failed",reason:"notification_write_failed"};
    if("skipped" in response&&response.skipped)return {ok:false,status:"skipped",reason:response.decision||"notification_policy"};
    if(!response.data)return {ok:false,status:"unobservable",reason:"notification_record_unverified"};
    return {ok:true,status:"executed",notification_id:response.data.id};
  }catch{return {ok:false,status:"unobservable",reason:"notification_outcome_uncertain"};}
}
