import {createStandardVoiceNativeHttpTransport} from "./standardVoiceNativeHttpTransport";
import {createNativeVoiceActorAssertions} from "./standardVoiceNativeActorAssertion";
import {StandardVoiceNativeGeneration} from "./standardVoiceNativeGeneration";
import {StandardVoiceNativeRendezvous} from "./standardVoiceNativeRendezvous";
import {StandardVoiceInstallProof} from "./standardVoiceInstallProof";
import {sendSandboxVoip} from "./standardVoiceSandboxApns";
import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
import type {ThreadVoiceRuntime,ThreadVoiceRuntimePorts} from "./threadVoiceRuntime";
type Options={
  runtime:ThreadVoiceRuntime;
  authorize:ThreadVoiceRuntimePorts["authorize"];
  verifyConsumerBearer:Parameters<typeof createStandardVoiceNativeHttpTransport>[1]["verifyConsumerBearer"];
  consumeApprovedVoucher:NonNullable<ConstructorParameters<typeof StandardVoiceNativeGeneration>[1]["consumeConfiguredVoucher"]>;
  actorAssertions:NonNullable<ReturnType<typeof createNativeVoiceActorAssertions>>;
  apns:Parameters<typeof sendSandboxVoip>[1];
  pinnedPublicKeySpki:Buffer;
  callerIdentity?:Parameters<typeof createStandardVoiceNativeHttpTransport>[1]["callerIdentity"];
};

export function createStandardNativeComposition(env:NodeJS.ProcessEnv,opts:Options) {
  const gate=parseThreadVoiceDeviceCanary(env);
  if(!gate||env.OYI_NATIVE_VOIP_SANDBOX_ENABLED!=="true"||!integratedThreadVoiceEnabled(env))return null;
  const snapshot={...env};
  const live=()=>env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true"&&integratedThreadVoiceEnabled(env)&&
    env.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY===snapshot.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY&&
    !!parseThreadVoiceDeviceCanary(snapshot);
  const {runtime}=opts;
  let pending:Awaited<ReturnType<typeof runtime.reserveNativeRinging>>=null;
  let closed=false, pendingStart=false;
  const generation=new StandardVoiceNativeGeneration(snapshot,{
    approvePilot:async()=>false,
    consumeConfiguredVoucher:opts.consumeApprovedVoucher,
    scopeIsCurrent:async s=>{
      if(closed||!live())return false;
      const {threadId,estateId,homeId,facilityActorId,residentActorId}=s;
      const common={threadId,estateId,homeId};
      const matches=(proof:Awaited<ReturnType<typeof opts.authorize>>)=>proof?.threadId===threadId&&proof.pair.estateId===estateId&&
        proof.pair.homeId===homeId&&proof.pair.facilityActorId===facilityActorId&&proof.pair.residentActorId===residentActorId;
      const auth=await Promise.all([
        opts.authorize({...common,surface:"facility",actorId:facilityActorId,peerId:residentActorId}),
        opts.authorize({...common,surface:"consumer",actorId:residentActorId,peerId:facilityActorId})]);
      return !closed&&live()&&auth.every(matches);
    },
    onRevoke:session=>{
      enrollment.revoke(session);
      if(pending){rendezvous.cancel(pending.callId);runtime.cancelNativeRinging(pending.scope,pending.callId);pending=null;}
    }
  });
  const rendezvous:StandardVoiceNativeRendezvous=new StandardVoiceNativeRendezvous(snapshot,{
    verifyInstallation:async proof=>!closed&&live()&&enrollment.verifyRegistered(proof),
    verifyRinging:(scope,callId,expires)=>runtime.verifyNativeRinging(scope,callId,expires)
  });
  const enrollment:StandardVoiceInstallProof=new StandardVoiceInstallProof(snapshot,{sessionIsCurrent:session=>generation.isCurrent(session),rendezvous});
  const transport=createStandardVoiceNativeHttpTransport(env,{generation,enrollment,rendezvous,runtime,
    callerIdentity:opts.callerIdentity,actorAssertions:opts.actorAssertions,verifyConsumerBearer:opts.verifyConsumerBearer,
    pinnedPublicKeySpki:opts.pinnedPublicKeySpki,pinnedPublicKeySha256:env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256??""});
  if(!transport)return null;

  return {
    ...transport,
    async wake(socketId:string){
      const registrationExpiry=enrollment.registeredUntil();
      if(closed||!live()||pendingStart||!registrationExpiry||registrationExpiry-Date.now()<3_000||!rendezvous.hasRegistration()) return null;
      pendingStart=true;
      let reserved:typeof pending=null;
      let accepted=false;
      let submitted=false;
      try{
        reserved=await runtime.reserveNativeRinging(socketId,Math.min(Date.now()+25_000,gate.expires,registrationExpiry));
        if(!reserved||closed||!live()) return null;
        pending=reserved;
        const wake=await rendezvous.issue(reserved.scope,reserved.callId,reserved.expires);
        if(!wake||closed||!live()||pending!==reserved)return null;
        const seat=reserved;
        const result=await sendSandboxVoip(wake,{...opts.apns,send:async(request,signal)=>{
          if(closed||!live()||pending!==seat||signal.aborted||!rendezvous.isWakeCurrent(seat.callId))throw new Error("obsolete_voice_wake");
          submitted=true;
          return opts.apns.send(request,signal);
        }});
        // A transport error/timeout after submission is ambiguous: preserve
        // the same native seat, never ring the web peer in parallel.
        accepted=(result==="accepted" || (submitted&&(result==="unavailable"||result==="expired")))&&!closed&&live()&&pending===reserved;
        if(result==="unregistered")generation.revoke();
        if(!accepted && runtime.cancelNativeRinging(reserved.scope,reserved.callId,true)) return submitted ? false as const : null;
        // A fast exact socket may already have redeemed while APNs resolves.
        if(!accepted && !rendezvous.wasRedeemed(reserved.callId))return submitted ? false as const : null;
        return {ok:true as const,callId:reserved.callId,expiresAt:new Date(reserved.expires).toISOString()};
      }catch{return submitted ? false as const : null;}
      finally{
        pendingStart=false;
        if(reserved&&!accepted){rendezvous.cancel(reserved.callId);runtime.cancelNativeRinging(reserved.scope,reserved.callId,true);}
        if(pending===reserved&&!accepted)pending=null;
      }
    },
    close(){closed=true;generation.revoke();transport.close();}
  };
}
