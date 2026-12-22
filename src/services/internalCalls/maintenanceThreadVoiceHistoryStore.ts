import {supabaseAdmin} from "../../supabase/supabaseClient";
import {maintenanceVoiceLease,type VerifiedMaintenanceThreadVoice} from "./maintenanceThreadVoiceAuthority";
import type {CallHistoryEntry} from "./internalCallPilot";

/** Separate writer. The RPC rechecks the assignment
 * under the same job lock, and no generic message route can insert its rows. */
export async function persistMaintenanceVoiceHistory(grant:VerifiedMaintenanceThreadVoice,entry:CallHistoryEntry){
  const p=maintenanceVoiceLease(process.env),pair=grant.pair;
  if(!p||grant.threadId!==entry.threadId||grant.threadId!==p.thread||
    grant.maintenance.requestId!==p.request||grant.maintenance.assignmentId!==p.assignment||
    pair.estateId!==p.estate||pair.homeId!==p.home||pair.facilityActorId!==p.technician||pair.residentActorId!==p.resident||
    ![p.resident,p.technician].includes(entry.callerId))return false;
  const {data,error}=await supabaseAdmin.rpc("append_maintenance_voice_terminal_history",{
    p_id:entry.callId,p_thread:p.thread,p_estate:p.estate,p_home:p.home,p_request:p.request,p_assignment:p.assignment,
    p_operator:p.technician,p_resident:p.resident,p_caller:entry.callerId,p_outcome:entry.outcome,p_ended_at:entry.endedAt,
    p_duration_seconds:entry.durationSeconds??null
  });
  if(error||data!==true)return false;
  // Only the newly inserted, server-authored terminal row can produce an
  // alert; retransmissions cannot create another. Re-check the precise
  // assignment and receiving actor after the transaction before dispatch.
  if(entry.outcome==="missed"){
    try{
      const {authorizeThreadVoiceFromStore}=await import("./threadVoiceAuthorityStore");
      const recipient=entry.callerId===p.resident?p.technician:p.resident;
      const authority=await authorizeThreadVoiceFromStore({actorId:recipient,peerId:entry.callerId,
        estateId:p.estate,homeId:p.home,threadId:p.thread,surface:recipient===p.resident?"consumer":"facility"});
      if(authority?.maintenance?.requestId===p.request&&authority.maintenance.assignmentId===p.assignment){
        const {NotificationService}=await import("../NotificationService");
        await NotificationService.sendToUser(recipient,{
          type:"message",title:"Missed voice call",message:"Open the maintenance conversation to call back.",
          entityId:entry.callId,
          payload:{kind:"chat.dm",thread_id:p.thread,message_id:entry.callId,estate_id:p.estate,home_id:p.home,
            maintenance_request_id:p.request,notification_key:`thread-voice:v1:${entry.callId}`},
          routing:{source_type:"message",source_id:p.thread,destination:"page",
            target:{target_type:"message",target_id:p.thread,open_as:"page",action:"inspect"},
            actionability:"informational",attention_eligible:false,queue_eligible:false,acknowledgement_required:false}
        });
      }
    }catch{/* History remains durable even if optional delivery fails. */}
  }
  return true;
}

/** Production runtime only; SQL keeps the same exact job/assignment lock,
 * participant checks and idempotent system-call insert as private mode. */
export async function persistProductionMaintenanceVoiceHistory(grant:VerifiedMaintenanceThreadVoice,entry:CallHistoryEntry){
 const {productionVoiceRuntimeGate}=await import("./productionVoiceRuntimeGate");
 const {authorizeProductionMaintenanceVoiceEvidenceFromStore}=await import("./productionMaintenanceVoiceAuthorityStore");
 const pair=grant.pair,fromFacility=entry.callerId===pair.facilityActorId;
 if(!productionVoiceRuntimeGate(process.env)||grant.threadId!==entry.threadId||![pair.facilityActorId,pair.residentActorId].includes(entry.callerId))return false;
 const scope={threadId:grant.threadId,estateId:pair.estateId,homeId:pair.homeId,actorId:entry.callerId,peerId:fromFacility?pair.residentActorId:pair.facilityActorId,surface:fromFacility?"facility" as const:"consumer" as const};
 const current=await authorizeProductionMaintenanceVoiceEvidenceFromStore(scope);
 if(!current||current.maintenance.requestId!==grant.maintenance.requestId||current.maintenance.assignmentId!==grant.maintenance.assignmentId)return false;
 const {data,error}=await supabaseAdmin.rpc("append_maintenance_voice_terminal_history",{
 p_id:entry.callId,p_thread:grant.threadId,p_estate:pair.estateId,p_home:pair.homeId,p_request:grant.maintenance.requestId,p_assignment:grant.maintenance.assignmentId,p_operator:pair.facilityActorId,p_resident:pair.residentActorId,p_caller:entry.callerId,p_outcome:entry.outcome,p_ended_at:entry.endedAt,p_duration_seconds:entry.durationSeconds??null});
 return !error&&data===true;
}
