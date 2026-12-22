import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import { persistProductionMaintenanceVoiceHistory,persistMaintenanceVoiceHistory } from "./maintenanceThreadVoiceHistoryStore";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { integratedThreadVoiceEnabled, productionDeviceCanaryAllows, type VerifiedThreadVoice } from "./threadVoiceAuthority";
import type { CallHistoryEntry } from "./internalCallPilot";

export async function persistStandardVoiceHistory(grant: VerifiedThreadVoice, entry: CallHistoryEntry): Promise<boolean> {
  const pair=grant.pair;
  if (!integratedThreadVoiceEnabled(process.env) || grant.threadId!==entry.threadId ||
    ![pair.facilityActorId,pair.residentActorId].includes(entry.callerId)) return false;
  const fromFacility = entry.callerId === pair.facilityActorId;
  if (!productionDeviceCanaryAllows({
    threadId: grant.threadId, estateId: pair.estateId, homeId: pair.homeId, actorId: entry.callerId,
    peerId: fromFacility ? pair.residentActorId : pair.facilityActorId,
    surface: fromFacility ? "facility" : "consumer",
  }, process.env)) return false;
  if(grant.maintenance&&productionVoiceRuntimeGate(process.env))return persistProductionMaintenanceVoiceHistory({...grant,maintenance:grant.maintenance},entry);
  if(grant.maintenance) return persistMaintenanceVoiceHistory({...grant,maintenance:grant.maintenance},entry);
  const recordDuration = entry.durationSeconds !== undefined;
  const {data,error}=await supabaseAdmin.rpc(recordDuration ? "append_verified_thread_voice_history_v2" : "append_verified_thread_voice_history_v1",{
    p_id:entry.callId,p_thread:grant.threadId,p_estate:pair.estateId,p_home:pair.homeId,
    p_operator:pair.facilityActorId,p_resident:pair.residentActorId,p_caller:entry.callerId,p_outcome:entry.outcome,p_ended_at:entry.endedAt,
    ...(recordDuration ? { p_duration_seconds: entry.durationSeconds } : {}),
  });
  // No implicit replay/duplicate notification; distinct SQL function verifies
  // authorization atomically and returns false if already durably written.
  if(error){ console.warn("verified_voice_history_write_failed",{code:error.code}); return false; }
  return data===true;
}
