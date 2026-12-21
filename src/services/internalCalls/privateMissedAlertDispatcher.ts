import {randomUUID} from "node:crypto";
import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";

export type MissedAlertRow = Readonly<{
  callId:string; threadId:string; estateId:string; homeId:string; recipientId:string;
  installationId:string; generationId:string; expiresAt:number;
}>;
type Outcome = "accepted"|"rejected"|"unknown"|"suppressed";
type Binding = Readonly<{
  actorId:string; installationId:string; generationId:string; activeUntil:number;
  kind:"ordinary_apns_alert"; topic:"com.ochiga.oyios"; environment:"sandbox";
}>;
const envelope = (callId:string) => ({
  aps:{alert:{title:"Missed voice call",body:"Open Oyi to see the call."}},
  v:1 as const,kind:"missed_voice_call" as const,ref:callId,
});
type Ports = {
  // Service-owned fresh canonical receipt, caller identity and active relationship.
  currentAndDurablyMissed(row:MissedAlertRow, facilityActorId:string):Promise<boolean>;
  policy(row:MissedAlertRow):Promise<"push"|"suppress">;
  binding(row:MissedAlertRow):Promise<Binding|null>;
  // Durably atomic, exact-scope and single-use. No expiry reclaims.
  claimOnce(row:MissedAlertRow, claimId:string):Promise<boolean>;
  finish(row:MissedAlertRow, claimId:string, outcome:Outcome):Promise<boolean>;
  // Rechecks/uses only this exact enrolled generation, never a generic sender
  // or a fallback registration. Refusal performs no external attempt.
  sendExactlyBoundAlert(binding:Binding, payload:ReturnType<typeof envelope>):Promise<"accepted"|"rejected"|"suppressed">;
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// Dormant composition seam: no scheduling, credentials, transport or route.
export function createPrivateMissedAlertDispatcher(env:NodeJS.ProcessEnv, ports:Ports, now=Date.now) {
  return async (candidate:MissedAlertRow):Promise<Outcome|"not_claimed"> => {
    const row = Object.freeze({...candidate});
    function gate(){
      if(env.OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED!=="true"||!integratedThreadVoiceEnabled(env))return null;
      const configured=parseThreadVoiceDeviceCanary(env,now());
      return configured && configured.residentActorId===row.recipientId && configured.threadId===row.threadId &&
        configured.estateId===row.estateId && configured.homeId===row.homeId &&
        uuid.test(row.installationId) && row.installationId===env.OYI_VOIP_SANDBOX_INSTALLATION_ID &&
        uuid.test(row.callId) && uuid.test(row.generationId) && Number.isSafeInteger(row.expiresAt) &&
        row.expiresAt>now() && row.expiresAt<=now()+60_000 ? configured:null;
    }
    async function eligible():Promise<Binding|null>{
      const configured=gate();
      if(!configured||!await ports.currentAndDurablyMissed(row,configured.facilityActorId)||
        !await ports.policy(row).then(decision=>decision==="push"))return null;
      const binding=await ports.binding(row);
      if(!binding || binding.actorId!==row.recipientId||binding.installationId!==row.installationId||
        binding.generationId!==row.generationId||binding.kind!=="ordinary_apns_alert"||
        binding.topic!=="com.ochiga.oyios"||binding.environment!=="sandbox"||
        !Number.isSafeInteger(binding.activeUntil)||binding.activeUntil<=now()||
        gate()?.facilityActorId!==configured.facilityActorId)return null;
      return Object.freeze({...binding});
    }
    const claimId=randomUUID();
    try {
      if(!await eligible()||!await ports.claimOnce(row,claimId))return "not_claimed";
    }catch{return "not_claimed";} // Uncertain claim may be burned, never send.
    let outcome:Outcome="suppressed";
    let binding:Binding|null=null;
    try{binding=await eligible();}catch{/* Recheck error suppresses claimed item. */}
    if(binding && gate() && binding.activeUntil>now()){
      try{
        const result=await ports.sendExactlyBoundAlert(binding,envelope(row.callId));
        outcome=result==="accepted"||result==="rejected"||result==="suppressed"?result:"unknown";
      }catch{outcome="unknown";}
    }
    try{await ports.finish(row,claimId,outcome);}catch{/* Claim stays burned. */}
    return outcome;
  };
}
