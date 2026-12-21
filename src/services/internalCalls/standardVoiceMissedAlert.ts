import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary,type VerifiedThreadVoice} from "./threadVoiceAuthority";
import type {CallHistoryEntry} from "./internalCallPilot";

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ALERT_TOPIC="com.ochiga.oyios";
type ExactRecipient={actorId:string;estateId:string;homeId:string;threadId:string;installationId:string};
type VerifiedAlertInstallation={kind:"ordinary_apns_alert";topic:typeof ALERT_TOPIC;environment:"sandbox";installationId:string;actorId:string;activeUntil:number};
type Intent=ExactRecipient&{callId:string;key:string;endedAt:string};
type Ports={
  // Service-side checks only: reverify canonical participants/current scope
  // and the exact server-written missed notification, never trust an app DTO.
  currentAndDurablyMissed(intent:Intent):Promise<boolean>;
  pinnedOrdinaryAlertInstallation(target:ExactRecipient):Promise<VerifiedAlertInstallation|null>;
  // Existing Messages decision, including opt-in, quiet hours and digest rules.
  policy(intent:Intent):Promise<"push"|"suppress">;
  // Trusted outbox must atomically recheck admission and insert on unique key.
  // No fallback sender, native CallKit event, or client-controlled targets.
  enqueueOnce(intent:Intent,alert:ReturnType<typeof envelope>):Promise<boolean>;
};
const envelope=(callId:string)=>({aps:{alert:{title:"Missed voice call",body:"Open Oyi to see the call."}},
  v:1 as const,kind:"missed_voice_call" as const,ref:callId});

/** Dormant Consumer sandbox contract. Not reachable from the runtime today.
 * Push references an opaque call ID; the authenticated recipient resolves the
 * DM on tap only after a current membership/receipt check. No scope IDs in APNs.
 */
export async function queuePrivateConsumerMissedVoiceAlert(
  grant:VerifiedThreadVoice,entry:CallHistoryEntry,env:NodeJS.ProcessEnv,ports:Ports,now=Date.now
){
  const installationId=env.OYI_VOIP_SANDBOX_INSTALLATION_ID??"";
  function eligible(){
    const gate=parseThreadVoiceDeviceCanary(env,now()), pair=grant.pair;
    return env.OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED==="true"&&integratedThreadVoiceEnabled(env)&&gate&&
      UUID.test(installationId)&&installationId===env.OYI_VOIP_SANDBOX_INSTALLATION_ID&&
      entry.outcome==="missed"&&UUID.test(entry.callId)&&entry.threadId===grant.threadId&&grant.threadId===gate.threadId&&
      entry.callerId===pair.facilityActorId&&entry.callerId===gate.facilityActorId&&pair.residentActorId===gate.residentActorId&&
      pair.estateId===gate.estateId&&pair.homeId===gate.homeId&&
      Number.isFinite(Date.parse(entry.endedAt))&&now()>=Date.parse(entry.endedAt)&&now()-Date.parse(entry.endedAt)<=60_000;
  }
  if(!eligible())return false;
  const target={actorId:grant.pair.residentActorId,estateId:grant.pair.estateId,homeId:grant.pair.homeId,threadId:grant.threadId,installationId};
  const intent={...target,callId:entry.callId,endedAt:entry.endedAt,key:"thread-voice:missed-alert:v1:"+entry.callId};
  try{
    if(await ports.policy(intent)!=="push"||!eligible())return false;
    const binding=await ports.pinnedOrdinaryAlertInstallation(target);
    if(!binding||binding.kind!=="ordinary_apns_alert"||binding.topic!==ALERT_TOPIC||binding.environment!=="sandbox"||
       binding.actorId!==target.actorId||binding.installationId!==installationId||!Number.isSafeInteger(binding.activeUntil)||
       binding.activeUntil<=now()||!eligible())return false;
    if(!await ports.currentAndDurablyMissed(intent)||!eligible()||binding.activeUntil<=now())return false;
    return await ports.enqueueOnce(intent,envelope(intent.callId));
  }catch{return false;}
}
