import {parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
import {randomUUID} from "node:crypto";
import {productionVoiceInstallScopeAllowed,type VoiceInstallSession,type VoiceInstallSeed} from "./productionVoiceInstallAuthority";
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DAY=86400_000;
type LoginActor={id:string;account_status?:unknown};
type Rpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
const exactHint=(v:unknown):v is Omit<VoiceInstallSeed,"actorId"|"expires">=>{
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const x=v as Record<string,unknown>;
 return Object.keys(x).sort().join(",")==="estateId,homeId,installationId,surface"&&
 [x.estateId,x.homeId,x.installationId].every(k=>typeof k==="string"&&ID.test(k))&&["consumer","facility"].includes(String(x.surface));
};
const validSession=(v:unknown):v is VoiceInstallSession=>{
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const x=v as VoiceInstallSession;
 return Object.keys(x).sort().join(",")==="actorId,estateId,expires,homeId,installationId,sessionId,surface"&&
 [x.actorId,x.estateId,x.homeId,x.installationId,x.sessionId].every(k=>typeof k==="string"&&ID.test(k))&&
 ["consumer","facility"].includes(x.surface)&&Number.isSafeInteger(x.expires);
};
/** Call ONLY after interactive credentials + any required OTP passed.
 * Installation and scope are untrusted hints; never accept an actor/session
 * or expiry supplied by the app. DB function checks current authority again. */
export async function createVoiceSessionAfterPasswordLogin(actor:LoginActor,hint:unknown,env:NodeJS.ProcessEnv,rpc:Rpc,now=Date.now()){
 if(env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED!=="true"||actor.account_status!=="active"||!exactHint(hint))return null;
 const seed:VoiceInstallSeed={...hint,actorId:actor.id,expires:Math.floor(now/1000)*1000+30*DAY};
 if(!productionVoiceInstallScopeAllowed(seed,env,now))return null;
 const session:VoiceInstallSession={...seed,sessionId:randomUUID()};
 try{
   const r=await rpc("start_production_voice_session",{p:session,expires:new Date(session.expires).toISOString()});
   if(r.error||r.data!==true)return null;
   if(!productionVoiceInstallScopeAllowed(session,env,Date.now())){
     await rpc("revoke_production_voice_session",{p:session});return null;
   }
   return session;
 }catch{return null;}
}
/** These claims must come directly from a cryptographically verified app JWT,
 * never req.user (which is hydrated), body, or native assertion. This does not
 * itself grant registration/call readiness. Every proof uses SQL current state.
 */
export function voiceSessionFromVerifiedLoginClaims(claims:unknown,now=Date.now()):VoiceInstallSession|null{
 if(!claims||typeof claims!=="object"||Array.isArray(claims))return null;
 const c=claims as Record<string,unknown>;
 const s=c.oyiVoiceSession;
 if(c.oyiSessionPurpose!=="interactive_password_login"||!validSession(s)||c.id!==s.actorId||
 !Number.isSafeInteger(c.exp)||!Number.isSafeInteger(c.iat)||Number(c.iat)*1000>now||Number(c.exp)*1000<=now||
 s.expires>Number(c.exp)*1000||s.expires<=now)return null;
 return {...s};
}
/** Logout is exact signed generation only; call even when rollout flags are
 * off or account membership has already been revoked. */
export async function revokeVoiceSessionAfterVerifiedLogout(claims:unknown,rpc:Rpc,now=Date.now()){
 const s=voiceSessionFromVerifiedLoginClaims(claims,now);
 if(!s)return {ok:false as const,reason:"no_valid_voice_session" as const};
 try{const r=await rpc("revoke_production_voice_session",{p:s});return r.error||r.data!==true?{ok:false as const,reason:"unavailable" as const}:{ok:true as const};}
 catch{return {ok:false as const,reason:"unavailable" as const};}
}

// A separately gated durable interactive generation, minted only after
// password/OTP success. Ordinary app JWT remains unchanged in capability.
export type VoiceInteractiveGeneration={generationId:string;actorId:string;expires:number};
export async function createVoiceInteractiveGeneration(actor:LoginActor,env:NodeJS.ProcessEnv,rpc:Rpc,now=Date.now()){
 if(env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED!=="true"||env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED!=="true"||actor.account_status!=="active")return null;
 const canary=parseThreadVoiceDeviceCanary(env,now);
 if(!canary||![canary.residentActorId,canary.facilityActorId].includes(actor.id))return null;
 const x:VoiceInteractiveGeneration={generationId:randomUUID(),actorId:actor.id,expires:Math.floor(now/1000)*1000+30*DAY};
 try{const r=await rpc("start_production_voice_interactive_generation",{g:x.generationId,a:x.actorId,ex:new Date(x.expires).toISOString()});return !r.error&&r.data===true?x:null;}catch{return null;}
}
export function voiceInteractiveFromVerifiedClaims(claims:unknown,now=Date.now()):VoiceInteractiveGeneration|null{
 if(!claims||typeof claims!=="object"||Array.isArray(claims))return null;
 const c=claims as Record<string,unknown>,x=c.oyiVoiceInteractiveGeneration as VoiceInteractiveGeneration;
 if(c.oyiSessionPurpose!=="interactive_password_login"||!x||typeof x!=="object"||Object.keys(x).sort().join(",")!=="actorId,expires,generationId"||
 x.actorId!==c.id||!ID.test(x.actorId)||!ID.test(x.generationId)||!Number.isSafeInteger(x.expires)||!Number.isSafeInteger(c.exp)||!Number.isSafeInteger(c.iat)||
 Number(c.iat)*1000>now||Number(c.exp)*1000<=now||x.expires>Number(c.exp)*1000||x.expires<=now)return null;
 return x;
}
export async function bindVoiceInteractiveGeneration(claims:unknown,hint:unknown,env:NodeJS.ProcessEnv,rpc:Rpc,now=Date.now()){
 if(env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED!=="true")return null;
 const x=voiceInteractiveFromVerifiedClaims(claims,now),canary=parseThreadVoiceDeviceCanary(env,now);
 if(!x||!canary||!hint||typeof hint!=="object"||Array.isArray(hint))return null;
 const h=hint as Record<string,unknown>,surface=x.actorId===canary.residentActorId?"consumer":x.actorId===canary.facilityActorId?"facility":null;
 if(!surface||h.estateId!==canary.estateId||h.homeId!==canary.homeId||typeof h.installationId!=="string"||!ID.test(h.installationId))return null;
 const p:VoiceInstallSession={actorId:x.actorId,estateId:canary.estateId,homeId:canary.homeId,installationId:h.installationId,surface,expires:x.expires,sessionId:randomUUID()};
 if(!productionVoiceInstallScopeAllowed(p,env,now))return null;
 try{const r=await rpc("bind_production_voice_interactive_generation",{g:x.generationId,a:x.actorId,p,ex:new Date(p.expires).toISOString()});
  if(r.error||!validSession(r.data)||r.data.actorId!==p.actorId||r.data.installationId!==p.installationId||r.data.estateId!==p.estateId||r.data.homeId!==p.homeId||r.data.surface!==p.surface||r.data.expires!==p.expires||!productionVoiceInstallScopeAllowed(r.data,env,Date.now()))return null;
  return r.data;
 }catch{return null;}
}
export async function revokeVoiceInteractiveGeneration(claims:unknown,rpc:Rpc,now=Date.now()){
 const x=voiceInteractiveFromVerifiedClaims(claims,now);if(!x)return false;
 try{const r=await rpc("revoke_production_voice_interactive_generation",{g:x.generationId,a:x.actorId});return !r.error&&r.data===true;}catch{return false;}
}
