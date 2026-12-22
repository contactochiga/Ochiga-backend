import {createHash} from "node:crypto";
import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import {productionDeviceCanaryAllows,validThreadVoiceScope,type ThreadVoiceScope,type VerifiedThreadVoice} from "./threadVoiceAuthority";
import {productionVoiceInstallScopeAllowed,type VoiceInstallSession} from "./productionVoiceInstallAuthority";
import {openProductionVoiceToken,type VoiceMaterialEnvelope} from "./productionVoiceMaterialSeal";
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,DIGEST=/^[a-f0-9]{64}$/;
type Rpc=(n:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
type Seat={session:VoiceInstallSession;keyDigest:string;tokenDigest:string;envelope:VoiceMaterialEnvelope};
type Proof={session:VoiceInstallSession;spki:string;leaseExpires:number};
type Ports={isMounted():boolean;authorize(scope:ThreadVoiceScope):Promise<VerifiedThreadVoice|null>;rpc:Rpc};
export function createProductionVoiceCapability(env:NodeJS.ProcessEnv,p:Ports,now=Date.now){
 return async(scope:ThreadVoiceScope)=>{
  try{
   const gate=productionVoiceRuntimeGate(env,now());
   if(!gate||!p.isMounted()||scope.surface!=="facility"||!validThreadVoiceScope(scope)||!productionDeviceCanaryAllows(scope,env,now()))return null;
   const opposite={...scope,surface:"consumer" as const,actorId:scope.peerId,peerId:scope.actorId};
   const [grant,peer]=await Promise.all([p.authorize(scope),p.authorize(opposite)]);
   const matches=(g:VerifiedThreadVoice|null)=>g?.threadId===scope.threadId&&g.pair.estateId===scope.estateId&&g.pair.homeId===scope.homeId&&g.pair.facilityActorId===scope.actorId&&g.pair.residentActorId===scope.peerId;
   if(!grant||!matches(grant)||!matches(peer)||peer?.maintenance?.requestId!==grant.maintenance?.requestId||peer?.maintenance?.assignmentId!==grant.maintenance?.assignmentId)return null;
   const r=await p.rpc("lookup_leased_production_voice_delivery_seats",{a:scope.peerId,e:scope.estateId,h:scope.homeId,s:"consumer",preferred:null});
   if(r.error||!Array.isArray(r.data)||r.data.length!==1)return null;
   const v=r.data[0] as Seat,s=v?.session;
   if(!s||s.actorId!==scope.peerId||s.estateId!==scope.estateId||s.homeId!==scope.homeId||s.surface!=="consumer"||!ID.test(s.sessionId)||!DIGEST.test(v.keyDigest)||!DIGEST.test(v.tokenDigest)||!productionVoiceInstallScopeAllowed(s,env,now()))return null;
   const token=openProductionVoiceToken(env,s,v.tokenDigest,v.envelope);if(!token)return null;token.fill(0);
   const read=await p.rpc("read_production_voice_handoff_seat",{sid:s.sessionId,i:s.installationId,k:v.keyDigest,t:v.tokenDigest});
   const proof=read.data as Proof|null;
   if(read.error||!proof||proof.session?.sessionId!==s.sessionId||proof.session.installationId!==s.installationId||proof.session.actorId!==scope.peerId||
      proof.session.estateId!==scope.estateId||proof.session.homeId!==scope.homeId||proof.session.surface!=="consumer"||typeof proof.spki!=="string"||Buffer.from(proof.spki,"base64url").toString("base64url")!==proof.spki||createHash("sha256").update(Buffer.from(proof.spki,"base64url")).digest("hex")!==v.keyDigest||!Number.isSafeInteger(proof.leaseExpires)||!p.isMounted()||!productionVoiceRuntimeGate(env,now()))return null;
   const latest=await p.authorize(scope);if(!matches(latest)||latest?.maintenance?.requestId!==grant.maintenance?.requestId||latest?.maintenance?.assignmentId!==grant.maintenance?.assignmentId||!p.isMounted()||!productionVoiceRuntimeGate(env,now()))return null;
   const expiry=Math.min(now()+30_000,gate.expires,s.expires,proof.leaseExpires);
   if(expiry<=now()+3000)return null;
   // Readiness only, no handoff, call ID, media credential, installation
   // details, ready token, or authority for native outgoing.
   return {version:1 as const,mode:"standard" as const,threadId:scope.threadId,estateId:scope.estateId,homeId:scope.homeId,
    actorId:scope.actorId,peerId:scope.peerId,...(grant.maintenance?{maintenance:{...grant.maintenance}}:{}),
    canStart:true as const,canReceive:false as const,expiresAt:new Date(expiry).toISOString()};
  }catch{return null;}
 };
}
let active:ReturnType<typeof createProductionVoiceCapability>|null=null;
export function mountProductionVoiceCapability(env:NodeJS.ProcessEnv,p:Ports){
 if(active)return ()=>{};
 const resolver=createProductionVoiceCapability(env,p);active=resolver;
 return ()=>{if(active===resolver)active=null;};
}
export async function productionVoiceCapability(scope:ThreadVoiceScope){return active?active(scope):null;}
