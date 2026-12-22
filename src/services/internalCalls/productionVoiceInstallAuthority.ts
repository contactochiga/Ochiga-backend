import {createHash,createPublicKey,randomBytes,randomUUID,verify} from "node:crypto";
import type {VoiceMaterialEnvelope} from "./productionVoiceMaterialSeal";
import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const TOKEN=/^(?:[a-f0-9]{2}){16,128}$/;
const B64=/^[A-Za-z0-9_-]+$/;
const DOMAIN="oyi-production-voice-install-v1";
export type VoiceInstallSeed={actorId:string;estateId:string;homeId:string;installationId:string;surface:"consumer"|"facility";expires:number};
export type VoiceInstallSession=VoiceInstallSeed&{sessionId:string};
export type VoiceInstallEnrollment={challengeId:string;challenge:string;publicKeySpki:string;signature:string;token:string;attestation:unknown};
type ProofInput={session:VoiceInstallSession;transcriptDigest:string;publicKeyDigest:string;attestation:unknown};
type AttestationProof={verified:true;transcriptDigest:string;publicKeyDigest:string;installationId:string;attestedKeyDigest:string};
// App Attest verifier must validate Apple's trust chain, app identity,
// environment, nonce/clientData hash and assertion counter. This interface
// alone does not certify the provider. No fallback to signature-only proof.
export type ProductionVoiceInstallPorts={
 freshLoginIsCurrent(seed:VoiceInstallSeed):Promise<boolean>;
 sessionIsCurrent(session:VoiceInstallSession):Promise<boolean>;
 verifyAppAttest(input:ProofInput):Promise<AttestationProof|null>;
 /** Required by HTTP integration. Digest-only foundation tests must not use it as a ready registration. */
 protectToken?(session:VoiceInstallSession,tokenDigest:string,token:Buffer):VoiceMaterialEnvelope|null;
 rpc(name:string,args:Record<string,unknown>):Promise<{data:unknown,error:unknown}>;
};
const digest=(x:Buffer|string)=>createHash("sha256").update(x).digest("hex");
function decode(x:unknown,max:number){
  if(typeof x!=="string"||x.length>max||!B64.test(x))return null;
  const b=Buffer.from(x,"base64url");return b.toString("base64url")===x?b:null;
}
function validSeed(s:VoiceInstallSeed){
  return [s.actorId,s.estateId,s.homeId,s.installationId].every(x=>ID.test(x))&&["consumer","facility"].includes(s.surface)&&Number.isSafeInteger(s.expires);
}
export function productionVoiceInstallScopeAllowed(s:VoiceInstallSeed,env:NodeJS.ProcessEnv,now:number){
  if(!validSeed(s)||s.expires<=now||s.expires-now>30*86400_000||
    env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED!=="true"||!integratedThreadVoiceEnabled(env))return false;
  // For now even dormant enrollment authority is confined to the existing
  // exact production device canary estate/home and actor seats.
  const p=parseThreadVoiceDeviceCanary(env,now);
  return Boolean(p&&s.estateId===p.estateId&&s.homeId===p.homeId&&
    s.actorId===(s.surface==="consumer"?p.residentActorId:p.facilityActorId));
}
export function productionVoiceInstallTranscript(s:VoiceInstallSession,challengeId:string,challenge:string,tokenDigest:string){
  return [DOMAIN,challengeId,challenge,s.installationId,s.actorId,s.sessionId,s.estateId,s.homeId,s.surface,tokenDigest].join("\n");
}
/** Durable authority only. No HTTP routes, APNs, socket, inbox or native
 * registration enablement. Every call must receive server-authenticated scope
 * from the future revocable login/session adapter, never body-derived scope. */
export class ProductionVoiceInstallAuthority{
 constructor(private readonly env:NodeJS.ProcessEnv,private readonly ports:ProductionVoiceInstallPorts,private readonly now=Date.now){}
 private active(s:VoiceInstallSession){return ID.test(s.sessionId)&&productionVoiceInstallScopeAllowed(s,this.env,this.now());}
 private async rpc(name:string,args:Record<string,unknown>){
   try{const r=await this.ports.rpc(name,args);return r.error?null:r.data;}catch{return null;}
 }
 private async current(s:VoiceInstallSession){
   try{return this.active(s)&&await this.ports.sessionIsCurrent(s)&&this.active(s);}catch{return false;}
 }
 /** Trusted auth-side generation mint, not a bearer-facing API. */
 async startAfterTrustedLogin(seed:VoiceInstallSeed):Promise<VoiceInstallSession|null>{
   if(!productionVoiceInstallScopeAllowed(seed,this.env,this.now()))return null;
   try{if(!await this.ports.freshLoginIsCurrent(seed)||!productionVoiceInstallScopeAllowed(seed,this.env,this.now()))return null;}catch{return null;}
   const session={...seed,sessionId:randomUUID()};
   if(await this.rpc("start_production_voice_session",{p:session,expires:new Date(seed.expires).toISOString()})!==true)return null;
   if(!this.active(session)){await this.revoke(session);return null;}
   return session;
 }
 async issue(s:VoiceInstallSession){
   if(!await this.current(s))return null;
   const challengeId=randomUUID(),challenge=randomBytes(32).toString("base64url");
   const expires=await this.rpc("issue_production_voice_challenge",{p:s,c:challengeId,n:digest(challenge)});
   if(typeof expires!=="string"||!Number.isFinite(Date.parse(expires))||Date.parse(expires)<=this.now()||!await this.current(s))return null;
   return {challengeId,challenge,expiresAt:expires};
 }
 async register(s:VoiceInstallSession,input:VoiceInstallEnrollment){
   if(!await this.current(s)||!ID.test(input.challengeId)||decode(input.challenge,64)?.length!==32)return null;
   // Atomically burn the one attempt in Postgres before validating signature.
   if(await this.rpc("consume_production_voice_challenge",{p:s,c:input.challengeId,n:digest(input.challenge)})!==true)return null;
   const spki=decode(input.publicKeySpki,160),sig=decode(input.signature,100);
   const attestation=input.attestation;
   if(!spki||!sig||!TOKEN.test(input.token)||attestation===null||attestation===undefined)return null;
   const keyDigest=digest(spki),tokenDigest=digest(input.token),transcript=productionVoiceInstallTranscript(s,input.challengeId,input.challenge,tokenDigest);
   try{
     const key=createPublicKey({key:spki,type:"spki",format:"der"});
     if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1"||
       !Buffer.from(key.export({type:"spki",format:"der"})).equals(spki)||!verify("sha256",Buffer.from(transcript),{key,dsaEncoding:"der"},sig))return null;
     const transcriptDigest=digest(transcript);
     const proof=await this.ports.verifyAppAttest({session:s,transcriptDigest,publicKeyDigest:keyDigest,attestation});
     if(!proof||proof.verified!==true||proof.transcriptDigest!==transcriptDigest||proof.publicKeyDigest!==keyDigest||
       proof.installationId!==s.installationId||!DIGEST.test(proof.attestedKeyDigest)||!await this.current(s))return null;
     const tokenBytes=Buffer.from(input.token,"utf8");
     let envelope:VoiceMaterialEnvelope|null=null;
     try{if(this.ports.protectToken)envelope=this.ports.protectToken(s,tokenDigest,tokenBytes);}finally{tokenBytes.fill(0);}
     if(this.ports.protectToken&&!envelope)return null;
     if(await this.rpc(envelope?"finalize_production_voice_install_with_token":"finalize_production_voice_install",
       {p:s,c:input.challengeId,k:keyDigest,t:tokenDigest,att:proof.attestedKeyDigest,...(envelope?{e:envelope}:{})})!==true)return null;
     if(!await this.current(s)){await this.revoke(s);return null;}
     return {registered:true as const,installationId:s.installationId,keyDigest,tokenDigest};
   }catch{return null;}
 }
 async verifyRegistration(s:VoiceInstallSession,input:{keyDigest:string;tokenDigest:string}){
   return DIGEST.test(input.keyDigest)&&DIGEST.test(input.tokenDigest)&&await this.current(s)&&
     await this.rpc("verify_production_voice_install",{p:s,k:input.keyDigest,t:input.tokenDigest})===true&&await this.current(s);
 }
 /** Revocation deliberately works with the flag off or an inactive account.
  * Only the trusted auth-side scope adapter may call it. */
 async revoke(s:VoiceInstallSession){
   if(!validSeed(s)||!ID.test(s.sessionId))return false;
   return await this.rpc("revoke_production_voice_session",{p:s})===true;
 }
}
