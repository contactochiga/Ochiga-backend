import {supabaseAdmin} from "../../supabase/supabaseClient";
import {maintenanceVoiceLease,type VerifiedMaintenanceThreadVoice} from "./maintenanceThreadVoiceAuthority";
import type {CallHistoryEntry} from "./internalCallPilot";

/** Draft separate writer (not mounted). The RPC rechecks the assignment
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
  return !error&&data===true;
}
