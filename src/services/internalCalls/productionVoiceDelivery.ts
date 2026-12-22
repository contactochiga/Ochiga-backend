import {connect as connectHttp2} from "node:http2";
import {sign,type KeyObject} from "node:crypto";
import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary,productionDeviceCanaryAllows,validThreadVoiceScope,type ThreadVoiceScope,type VerifiedThreadVoice} from "./threadVoiceAuthority";
import {productionVoiceInstallScopeAllowed,type VoiceInstallSession} from "./productionVoiceInstallAuthority";
import {openProductionVoiceToken,type VoiceMaterialEnvelope} from "./productionVoiceMaterialSeal";
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const HANDOFF=/^[A-Za-z0-9_-]{43}$/;
const AUTH=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const TOKEN=/^(?:[a-f0-9]{2}){16,128}$/;
const APNS="https://api.push.apple.com";
const MAX_RING=30_000;
type Rpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown,error:unknown}>;
export type ProductionVoiceCall={scope:ThreadVoiceScope;callId:string;deadline:number;maintenance?:{requestId:string;assignmentId:string};preferredInstallationId?:string};
type Seat={session:VoiceInstallSession;keyDigest:string;tokenDigest:string;envelope:VoiceMaterialEnvelope};
export type ProductionNativePreference={kind:"native_preferred";installationId:string;sessionId:string;tokenDigest:string;keyDigest:string};
export type DeliveryResult="accepted"|"not_available"|"expired"|"unregistered"|"rejected"|"unavailable";
export type ProductionApnsRequest={origin:typeof APNS;headers:Readonly<Record<string,string>>;payload:string};
type Ports={
 rpc:Rpc;
 /** Server-owned current thread+assignment authority, never wire trust. */
 authorize(call:ProductionVoiceCall):Promise<VerifiedThreadVoice|null>;
 /** Runtime owning the pending ring verifies exact call ID/deadline/actor
  * and assignment; this foundation cannot create a call. */
 verifyRinging(call:ProductionVoiceCall):Promise<boolean>;
 /** Mandatory owner-only bound ticket verification before delivery. */
 verifyWakeTicket(call:ProductionVoiceCall,seat:ProductionNativePreference,handoff:string):Promise<boolean>;
 providerToken():Promise<string>;
 send(request:ProductionApnsRequest,signal:AbortSignal):Promise<{status:number}>;
 now?():number;
};
function validCall(c:ProductionVoiceCall,env:NodeJS.ProcessEnv,now:number){
 return Boolean(env.OYI_PRODUCTION_VOICE_NATIVE_DELIVERY_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED==="true"&&env.OYI_NATIVE_VOIP_SANDBOX_ENABLED!=="true"&&
 env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED==="true"&&
 env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED==="true"&&integratedThreadVoiceEnabled(env)&&
 validThreadVoiceScope(c.scope)&&productionDeviceCanaryAllows(c.scope,env,now)&&ID.test(c.callId)&&Number.isSafeInteger(c.deadline)&&
 c.deadline>now&&c.deadline-now<=MAX_RING&&c.deadline<=(parseThreadVoiceDeviceCanary(env,now)?.expires||0)&&(!c.preferredInstallationId||ID.test(c.preferredInstallationId))&&
 (!c.maintenance||(ID.test(c.maintenance.requestId)&&ID.test(c.maintenance.assignmentId))));
}
function grantMatches(c:ProductionVoiceCall,g:VerifiedThreadVoice|null){
 if(!g)return false;
 const s=c.scope,p=g.pair;
 return g.threadId===s.threadId&&p.estateId===s.estateId&&p.homeId===s.homeId&&
 p.facilityActorId===(s.surface==="facility"?s.actorId:s.peerId)&&p.residentActorId===(s.surface==="consumer"?s.actorId:s.peerId)&&
 (c.maintenance?g.maintenance?.requestId===c.maintenance.requestId&&g.maintenance?.assignmentId===c.maintenance.assignmentId:!g.maintenance);
}
const recipientSurface=(c:ProductionVoiceCall)=>c.scope.surface==="consumer"?"facility":"consumer";
function topicFor(c:ProductionVoiceCall,env:NodeJS.ProcessEnv){
 const prefix=recipientSurface(c)==="consumer"?"OYI_PRODUCTION_VOICE_CONSUMER":"OYI_PRODUCTION_VOICE_FACILITY";
 const app=env[prefix+"_APP_ID"]||"";
 if(!/^[A-Z0-9]{10}\.[A-Za-z0-9.-]{1,200}$/.test(app))return null;
 const bundle=app.slice(11);
 return bundle.endsWith(".voip")?null:bundle+".voip";
}
function preference(seat:Seat):ProductionNativePreference{
 return {kind:"native_preferred",installationId:seat.session.installationId,sessionId:seat.session.sessionId,keyDigest:seat.keyDigest,tokenDigest:seat.tokenDigest};
}
function same(a:ProductionNativePreference,b:ProductionNativePreference){
 return a.kind===b.kind&&a.installationId===b.installationId&&a.sessionId===b.sessionId&&a.keyDigest===b.keyDigest&&a.tokenDigest===b.tokenDigest;
}
function validSeat(x:unknown,c:ProductionVoiceCall,env:NodeJS.ProcessEnv,now:number):x is Seat{
 if(!x||typeof x!=="object")return false;const v=x as Seat,s=v.session;
 return Boolean(s&&ID.test(s.sessionId)&&ID.test(s.installationId)&&s.actorId===c.scope.peerId&&s.estateId===c.scope.estateId&&s.homeId===c.scope.homeId&&s.surface===recipientSurface(c)&&
 productionVoiceInstallScopeAllowed(s,env,now)&&DIGEST.test(v.keyDigest)&&DIGEST.test(v.tokenDigest)&&v.envelope&&typeof v.envelope==="object");
}
/** Read-only native preference plus separately claimed send authority. Not
 * invoked by standard runtime or inbox readiness. No generic fallback on
 * ambiguity, revoked authority, failure or APNs timeout. */
export class ProductionVoiceDelivery{
 private now:()=>number;
 constructor(private readonly env:NodeJS.ProcessEnv,private readonly ports:Ports){this.now=ports.now??Date.now;}
 private async current(c:ProductionVoiceCall){
  try{return validCall(c,this.env,this.now())&&grantMatches(c,await this.ports.authorize(c))&&await this.ports.verifyRinging(c)&&validCall(c,this.env,this.now());}catch{return false;}
 }
 private async lookup(c:ProductionVoiceCall,preferred?:string):Promise<Seat|null>{
  const r=await this.ports.rpc("lookup_leased_production_voice_delivery_seats",{a:c.scope.peerId,e:c.scope.estateId,h:c.scope.homeId,s:recipientSurface(c),preferred:preferred||null});
  if(r.error||!Array.isArray(r.data)||r.data.length!==1)return null;
  const seat=r.data[0];return validSeat(seat,c,this.env,this.now())&&(!preferred||seat.session.installationId===preferred)?seat:null;
 }
 async preferNative(c:ProductionVoiceCall):Promise<ProductionNativePreference|null>{
  try{
   if(!topicFor(c,this.env)||!await this.current(c))return null;
   const seat=await this.lookup(c,c.preferredInstallationId);if(!seat)return null;
   const token=openProductionVoiceToken(this.env,seat.session,seat.tokenDigest,seat.envelope);
   if(!token)return null;token.fill(0);
   return await this.current(c)?preference(seat):null;
  }catch{return null;}
 }
 async deliver(c:ProductionVoiceCall,target:ProductionNativePreference,handoff:string):Promise<DeliveryResult>{
  if(!HANDOFF.test(handoff)||!ID.test(target.installationId)||!ID.test(target.sessionId)||!DIGEST.test(target.keyDigest)||!DIGEST.test(target.tokenDigest))return "not_available";
  const topic=topicFor(c,this.env);
  if(!topic||!await this.current(c))return "not_available";
  let token:Buffer|null=null;
  try{
   const seat=await this.lookup(c,c.preferredInstallationId);
   if(!seat||!same(preference(seat),target)||!await this.ports.verifyWakeTicket(c,target,handoff))return "not_available";
   token=openProductionVoiceToken(this.env,seat.session,seat.tokenDigest,seat.envelope);if(!token)return "not_available";
   if(!await this.current(c))return "not_available";
   const claim=await this.ports.rpc("claim_leased_production_voice_delivery",{p:seat.session,k:seat.keyDigest,t:seat.tokenDigest,c:c.callId,th:c.scope.threadId,caller:c.scope.actorId,deadline:new Date(c.deadline).toISOString(),job:c.maintenance?.requestId||null,assignment:c.maintenance?.assignmentId||null});
   if(claim.error||claim.data!==true)return "not_available";
   // Provider credentials are acquired only after durable one-attempt claim.
   // Recheck target generation, authority and pending ticket after that await.
   const abort=new AbortController(),remaining=c.deadline-this.now();
   if(remaining<=0)return "expired";
   const timer=setTimeout(()=>abort.abort(),Math.min(2500,remaining));
   let onAbort:(()=>void)|undefined;
   try{
    const timedOut=new Promise<DeliveryResult>(resolve=>{onAbort=()=>resolve(c.deadline<=this.now()?"expired":"unavailable");abort.signal.addEventListener("abort",onAbort,{once:true});});
    const operation=(async():Promise<DeliveryResult>=>{
     try{
      const auth=await this.ports.providerToken();if(!AUTH.test(auth)||auth.length>4096||abort.signal.aborted)return "not_available";
      if(!await this.current(c)||!await this.ports.verifyWakeTicket(c,target,handoff))return "not_available";
      const fresh=await this.lookup(c,c.preferredInstallationId);if(!fresh||!same(preference(fresh),target)||!validCall(c,this.env,this.now())||abort.signal.aborted)return "not_available";
      // Verify ciphertext was not changed/corrupted during token-provider wait.
      const latest=openProductionVoiceToken(this.env,fresh.session,fresh.tokenDigest,fresh.envelope);if(!latest)return "not_available";
      const identical=latest.equals(token!);latest.fill(0);if(!identical||!await this.current(c)||!await this.ports.verifyWakeTicket(c,target,handoff)||abort.signal.aborted)return "not_available";
      const lease=await this.ports.rpc("production_voice_delivery_lease_current",{p:fresh.session,k:fresh.keyDigest});
      if(lease.error||lease.data!==true||abort.signal.aborted||!validCall(c,this.env,this.now()))return "not_available";
      const response=await this.ports.send({origin:APNS,headers:{":method":"POST",":path":"/3/device/"+token!.toString("utf8"),
       "content-type":"application/json",authorization:"bearer "+auth,"apns-push-type":"voip","apns-topic":topic,"apns-priority":"10","apns-expiration":"0"},
       payload:JSON.stringify({aps:{},v:1,callId:c.callId,expiresAt:new Date(c.deadline).toISOString(),handoff})},abort.signal);
      if(abort.signal.aborted)return "unavailable";
      if(response.status===200)return "accepted"; // not a ring or successful answer
      if(response.status===410){
       await this.ports.rpc("invalidate_production_voice_delivery_token",{p:seat.session,k:seat.keyDigest,t:seat.tokenDigest}).catch(()=>null);return "unregistered";
      }
      return response.status===429||response.status>=500?"unavailable":"rejected";
     }catch{return "unavailable";}
    })();
    return await Promise.race([operation,timedOut]);
   }finally{clearTimeout(timer);if(onAbort)abort.signal.removeEventListener("abort",onAbort);}
  }catch{return "unavailable";}finally{token?.fill(0);}
 }
}

/** Explicit production-only transport, not started/mounted by this module.
 * Caller's trusted policy must provide exact approved topic; no sandbox or
 * generic notification fallback and no runtime secret reader. */
export function productionVoipHttp2(approvedTopic:string,request:ProductionApnsRequest,signal:AbortSignal):Promise<{status:number}>{
 const h=request.headers,auth=h.authorization;
 let payload:unknown;
 try{payload=JSON.parse(request.payload);}catch{return Promise.reject(Error("production_voip_invalid_payload"));}
 const p=payload as {aps?:unknown;v?:unknown;callId?:unknown;expiresAt?:unknown;handoff?:unknown};
 if(!p||typeof p!=="object"||Object.keys(p).sort().join(",")!=="aps,callId,expiresAt,handoff,v"||
 !p.aps||typeof p.aps!=="object"||Array.isArray(p.aps)||Object.keys(p.aps).length!==0||p.v!==1||
 typeof p.callId!=="string"||!ID.test(p.callId)||typeof p.handoff!=="string"||!HANDOFF.test(p.handoff)||
 typeof p.expiresAt!=="string"||!Number.isFinite(Date.parse(p.expiresAt))||new Date(Date.parse(p.expiresAt)).toISOString()!==p.expiresAt||
 Date.parse(p.expiresAt)<=Date.now()||Date.parse(p.expiresAt)-Date.now()>MAX_RING)return Promise.reject(Error("production_voip_invalid_payload"));
 if(!/^[A-Za-z0-9.-]{1,200}\.voip$/.test(approvedTopic)||request.origin!==APNS||h["apns-topic"]!==approvedTopic||
 h[":method"]!=="POST"||!h[":path"]?.startsWith("/3/device/")||!TOKEN.test(h[":path"].slice(10))||
 h["apns-push-type"]!=="voip"||typeof auth!=="string"||!auth.startsWith("bearer ")||auth.length>4103||!AUTH.test(auth.slice(7))||
 Buffer.byteLength(request.payload)>1024||signal.aborted)return Promise.reject(Error("production_voip_invalid_request"));
 return new Promise((resolve,reject)=>{
  const session=connectHttp2(APNS);let done=false;
  const finish=(status?:number)=>{if(done)return;done=true;signal.removeEventListener("abort",abort);session.destroy();
   status===undefined?reject(Error("production_voip_transport_failed")):resolve({status});};
  const abort=()=>finish();signal.addEventListener("abort",abort,{once:true});
  session.on("error",()=>finish());session.on("close",()=>finish());
  try{
   const stream=session.request({":method":"POST",":path":h[":path"],"content-type":"application/json",authorization:auth,
    "apns-push-type":"voip","apns-topic":approvedTopic,"apns-priority":"10","apns-expiration":"0"});
   stream.on("error",()=>finish());stream.on("response",h=>finish(typeof h[":status"]==="number"?h[":status"]:undefined));
   stream.on("end",()=>finish());stream.end(request.payload);
  }catch{finish();}
 });
}

/** Dedicated APNs signer primitive, no key reader or environment fallback.
 * Caller supplies a separately approved production-only KeyObject. */
export function createProductionVoipProviderTokenSigner(input:{teamId:string;keyId:string;key:KeyObject},now=Date.now){
 if(!/^[A-Z0-9]{10}$/.test(input.teamId)||! /^[A-Z0-9]{10}$/.test(input.keyId)||input.key.type!=="private"||
 input.key.asymmetricKeyType!=="ec"||input.key.asymmetricKeyDetails?.namedCurve!=="prime256v1")return null;
 const encode=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
 let cache:{iat:number;token:string}|null=null;
 return async()=>{
   const iat=Math.floor(now()/1000);
   if(!Number.isSafeInteger(iat)||iat<=0)throw Error("production_voip_signer_unavailable");
   if(cache&&iat>=cache.iat&&iat-cache.iat<2400)return cache.token;
   const signed=encode({alg:"ES256",kid:input.keyId})+"."+encode({iss:input.teamId,iat});
   const token=signed+"."+sign("sha256",Buffer.from(signed),{key:input.key,dsaEncoding:"ieee-p1363"}).toString("base64url");
   cache={iat,token};return token;
 };
}
