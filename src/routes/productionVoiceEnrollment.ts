import express,{type Request} from "express";
import jwt from "jsonwebtoken";
import {createHash,createPublicKey,randomBytes,randomUUID,verify} from "node:crypto";
import {access,constants} from "node:fs/promises";
import {ProductionVoiceInstallAuthority,productionVoiceInstallScopeAllowed,type ProductionVoiceInstallPorts,type VoiceInstallSession,type VoiceInstallEnrollment} from "../services/internalCalls/productionVoiceInstallAuthority";
import {voiceSessionFromVerifiedLoginClaims,bindVoiceInteractiveGeneration} from "../services/internalCalls/productionVoiceLoginAuthority";
import {createProductionVoiceAppleAttestVerifier} from "../services/internalCalls/productionVoiceAppleAttestAdapter";
import {createPinnedAppleAttestPolicy} from "../services/internalCalls/appleAppAttestTrust";
import type {AppleAttestPolicy} from "../services/internalCalls/appleAppAttestVerifier";
import {createProductionVoiceMaterialSealer} from "../services/internalCalls/productionVoiceMaterialSeal";
type ReceiptInput=Parameters<AppleAttestPolicy["verifyReceipt"]>[0];
type Rpc=ProductionVoiceInstallPorts["rpc"];
type Dependencies={env:NodeJS.ProcessEnv;appJwtKey?:string;rpc:Rpc;
 /** Trusted test/embedding dependency, never accepted from wire requests. */
 policyFactory?:(session:VoiceInstallSession,retain:(input:ReceiptInput)=>Promise<boolean>)=>Promise<AppleAttestPolicy|null>};
const SHA=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
const MAX_ATTEST=180000;
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const B64=/^[A-Za-z0-9_-]+$/;
const TOKEN=/^(?:[a-f0-9]{2}){16,128}$/;
const string=(v:unknown,max:number,pattern:RegExp)=>typeof v==="string"&&v.length<=max&&pattern.test(v);
function exact(v:unknown,keys:string[]):v is Record<string,unknown>{
 return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===keys.slice().sort().join(",");
}
function enrollment(v:unknown):v is VoiceInstallEnrollment{
 if(!exact(v,["challengeId","challenge","publicKeySpki","signature","token","attestation"]))return false;
 return string(v.challengeId,36,ID)&&string(v.challenge,64,B64)&&string(v.publicKeySpki,160,B64)&&string(v.signature,100,B64)&&string(v.token,256,TOKEN)&&
 exact(v.attestation,["kind","keyId","object"])&&typeof v.attestation.kind==="string"&&["attestation","assertion"].includes(v.attestation.kind)&&
 typeof v.attestation.keyId==="string"&&/^[A-Za-z0-9+/]{43}=$/.test(v.attestation.keyId)&&string(v.attestation.object,MAX_ATTEST,B64);
}
const configGate=(env:NodeJS.ProcessEnv)=>env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED==="true"&&
 env.OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED==="true";
async function defaultPolicy(env:NodeJS.ProcessEnv,session:VoiceInstallSession,retain:(input:ReceiptInput)=>Promise<boolean>){
 const prefix=session.surface==="consumer"?"OYI_PRODUCTION_VOICE_CONSUMER":"OYI_PRODUCTION_VOICE_FACILITY";
 const appId=env[prefix+"_APP_ID"]||"",versions=(env[prefix+"_BUNDLE_VERSIONS"]||"").split(",").filter(Boolean);
 const categories=(env[prefix+"_VALIDATION_CATEGORIES"]||"").split(",").filter(Boolean).map(Number);
 const opensslPath=env.OYI_PRODUCTION_VOICE_OPENSSL_PATH||"";
 // Trusted explicit executable, never a client path or shell.
 if(!["/usr/bin/openssl","/usr/local/bin/openssl","/opt/homebrew/bin/openssl"].includes(opensslPath)||
 !/^[A-Z0-9]{10}\.[A-Za-z0-9.-]{1,200}$/.test(appId)||!versions.length||versions.some(v=>!/^\d+(?:\.\d+){0,3}$/.test(v))||
 !categories.length||categories.some(c=>c!==2&&c!==4))return null;
 try{await access(opensslPath,constants.X_OK);}catch{return null;}
 return createPinnedAppleAttestPolicy({appId,allowedValidationCategories:categories,allowedBundleVersions:versions,opensslPath,retainVerifiedReceipt:retain});
}
function verified(req:Request,key?:string,web=false){
 if(!key||(!web&&req.headers.origin)||Object.keys(req.query||{}).length)return null;
 // Native URLSession path only; no browser origin or duplicate Authorization.
 const count=req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()==="authorization").length;
 const token=typeof req.headers.authorization==="string"?req.headers.authorization.match(/^Bearer ([^\s]+)$/i)?.[1]:null;
 if(count!==1||!token||token.length>8192)return null;
 try{
  const claims=jwt.verify(token,key,{algorithms:["HS256"]}),session=voiceSessionFromVerifiedLoginClaims(claims);
  if(!session||(!web&&session.installationId!==req.params.installationId))return null;
  if(req.headers["x-oyi-estate-id"]!==undefined&&req.headers["x-oyi-estate-id"]!==session.estateId||
     req.headers["x-oyi-home-id"]!==undefined&&req.headers["x-oyi-home-id"]!==session.homeId)return null;
  return {claims,session};
 }catch{return null;}
}
const bridgeGate=(env:NodeJS.ProcessEnv)=>configGate(env)&&env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED==="true";
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const canonical=(v:unknown,len?:number)=>typeof v==="string"&&B64.test(v)&&v.length<=160&&Buffer.from(v,"base64url").toString("base64url")===v&&(len===undefined||Buffer.from(v,"base64url").length===len);
function publicKey(spki:unknown){
 if(!canonical(spki))return null;
 try{const der=Buffer.from(spki as string,"base64url"),key=createPublicKey({key:der,format:"der",type:"spki"});
  return key.asymmetricKeyType==="ec"&&key.asymmetricKeyDetails?.namedCurve==="prime256v1"&&Buffer.from(key.export({format:"der",type:"spki"})).equals(der)?{key,digest:SHA(der)}:null;
 }catch{return null;}
}
function proof(spki:unknown,signature:unknown,transcript:string){
 const k=publicKey(spki);
 try{return k&&canonical(signature)&&verify("sha256",Buffer.from(transcript),{key:k.key,dsaEncoding:"der"},Buffer.from(signature as string,"base64url"))?k:null;}catch{return null;}
}
/** Mount ahead of generic HTTP body logging. No caller-supplied context, raw
 * token response, push delivery or call-ready marker. Default-off and exact
 * production canary gates are kept at every proof transition. */
export function createProductionVoiceEnrollmentRouter(deps:Dependencies){
 const router=express.Router();
 router.use(express.json({limit:"200kb",strict:true}));
 router.use((_req,res,next)=>{res.set("Cache-Control","no-store");next();});
 async function buildPorts(session:VoiceInstallSession){
   if(!configGate(deps.env)||!productionVoiceInstallScopeAllowed(session,deps.env,Date.now()))return null;
   const sealer=createProductionVoiceMaterialSealer(deps.env);if(!sealer)return null;
   const retain=async(input:ReceiptInput)=>{
     if(!configGate(deps.env)||!productionVoiceInstallScopeAllowed(session,deps.env,Date.now()))return false;
     const receiptDigest=SHA(input.receipt),keyDigest=Buffer.from(input.keyId,"base64").toString("hex");
     const e=sealer.seal("apple-app-attest-receipt",session,receiptDigest,input.receipt);
     if(!e||!/^[a-f0-9]{64}$/.test(keyDigest))return false;
     try{const r=await deps.rpc("retain_production_voice_receipt",{p:session,app:input.appId,k:keyDigest,r:receiptDigest,e});return !r.error&&r.data===true;}catch{return false;}
   };
   const policy=await (deps.policyFactory?deps.policyFactory(session,retain):defaultPolicy(deps.env,session,retain));
   if(!policy)return null;
   const current=async(s:VoiceInstallSession)=>{
     if(!configGate(deps.env)||!productionVoiceInstallScopeAllowed(s,deps.env,Date.now()))return false;
     try{const r=await deps.rpc("current_production_voice_session",{p:s});return !r.error&&r.data===true;}catch{return false;}
   };
   return {
     rpc:deps.rpc,freshLoginIsCurrent:async()=>false,sessionIsCurrent:current,
     verifyAppAttest:createProductionVoiceAppleAttestVerifier({env:deps.env,rpc:deps.rpc,policyForSurface:surface=>surface===session.surface?policy:null}),
     protectToken:(s:VoiceInstallSession,digest:string,token:Buffer)=>sealer.seal("apns-production-token",s,digest,token)
   };
 }
 async function build(session:VoiceInstallSession){const ports=await buildPorts(session);return ports?new ProductionVoiceInstallAuthority(deps.env,ports):null;}
 async function rpc(name:string,args:Record<string,unknown>){const r=await deps.rpc(name,args);return r.error?null:r.data;}
 async function native(req:Request,action:string){
   if(!bridgeGate(deps.env)||req.headers.origin||Object.keys(req.query||{}).length)return null;
   for(const header of ["authorization","x-oyi-voice-nonce","x-oyi-voice-signature"]){if(req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===header).length!==1)return null;}
   const credential=String(req.headers.authorization||"").match(/^OyiVoice ([A-Za-z0-9_-]+)$/)?.[1],nonce=req.headers["x-oyi-voice-nonce"],signature=req.headers["x-oyi-voice-signature"];
   if(!canonical(credential,32)||!canonical(nonce,32)||!ID.test(String(req.params.installationId)))return null;
   const d=digest(credential!),record=await rpc("read_production_voice_native_credential",{d,installation:req.params.installationId}) as {permitId:string;spki:string;keyDigest:string;session:VoiceInstallSession}|null;
   if(!record||!record.session||!ID.test(record.permitId)||!productionVoiceInstallScopeAllowed(record.session,deps.env,Date.now())||
    record.session.installationId!==req.params.installationId||req.headers["x-oyi-estate-id"]!==undefined&&req.headers["x-oyi-estate-id"]!==record.session.estateId||
    req.headers["x-oyi-home-id"]!==undefined&&req.headers["x-oyi-home-id"]!==record.session.homeId)return null;
   const k=proof(record.spki,signature,["oyi-production-voice-enrollment-request-v1",credential,record.session.installationId,action,nonce].join("\n"));
   if(!k||k.digest!==record.keyDigest)return null;
   if(await rpc("consume_production_voice_native_nonce",{p:record.session,i:record.permitId,d,n:digest(nonce as string)})!==true)return null;
   return {session:record.session,keyDigest:k.digest};
 }
 async function authorized(req:Request,action:string){
   if(deps.env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED==="true")return native(req,action);
   const a=verified(req,deps.appJwtKey);return a?{session:a.session,claims:a.claims,keyDigest:null}:null;
 }
 router.post("/permit",async(req,res)=>{
   try{
    if(!bridgeGate(deps.env))return res.status(404).json({error:"not_available"});
    const b=req.body;if(!exact(b,["v","installationId","nonce","publicKeySpki"])||b.v!==1||!string(b.installationId,36,ID)||!canonical(b.nonce,32))return res.status(400).json({error:"invalid_request"});
    const k=publicKey(b.publicKeySpki);if(!k)return res.status(400).json({error:"invalid_request"});
    if(req.headers.origin!=="capacitor://localhost")return res.status(401).json({error:"not_authorized"});
    let a=verified(req,deps.appJwtKey,true);
    if(deps.env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED==="true"){
      const count=req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()==="authorization").length;
      const bearer=String(req.headers.authorization||"").match(/^Bearer ([^\s]+)$/i)?.[1];
      if(count!==1||!bearer||bearer.length>8192||!deps.appJwtKey||Object.keys(req.query||{}).length)return res.status(401).json({error:"not_authorized"});
      let claims;try{claims=jwt.verify(bearer,deps.appJwtKey,{algorithms:["HS256"]});}catch{return res.status(401).json({error:"not_authorized"});}
      const session=await bindVoiceInteractiveGeneration(claims,{installationId:b.installationId,estateId:req.headers["x-oyi-estate-id"],homeId:req.headers["x-oyi-home-id"]},deps.env,deps.rpc);
      a=session?{session,claims}:null;
    }
    if(!a)return res.status(401).json({error:"not_authorized"});
    if(b.installationId!==a.session.installationId)return res.status(400).json({error:"invalid_request"});
    if(!productionVoiceInstallScopeAllowed(a.session,deps.env,Date.now())||!await build(a.session))return res.status(404).json({error:"not_available"});
    const permitId=randomUUID(),permit=randomBytes(32).toString("base64url");
    const expiresAt=await rpc("issue_production_voice_native_permit",{p:a.session,i:permitId,d:digest(permit),n:digest(b.nonce as string),k:k.digest,spki:b.publicKeySpki});
    return typeof expiresAt==="string"?res.json({permitId,permit,expiresAt}):res.status(409).json({error:"permit_not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/permit/consume",async(req,res)=>{
   try{
    if(!bridgeGate(deps.env))return res.status(404).json({error:"not_available"});
    const b=req.body;if(req.headers.origin||req.headers.authorization||Object.keys(req.query||{}).length||!exact(b,["permitId","permit","installationId","nonce","signature"])||!string(b.permitId,36,ID)||!string(b.installationId,36,ID)||!canonical(b.permit,32)||!canonical(b.nonce,32))return res.status(400).json({error:"invalid_request"});
    const args={i:b.permitId,d:digest(b.permit as string),n:digest(b.nonce as string)};
    const r=await rpc("read_production_voice_native_permit",{...args,installation:b.installationId}) as {spki:string;keyDigest:string;session:VoiceInstallSession}|null;
    if(!r||r.session.installationId!==b.installationId||!productionVoiceInstallScopeAllowed(r.session,deps.env,Date.now()))return res.status(409).json({error:"permit_not_available"});
    const k=proof(r.spki,b.signature,["oyi-production-voice-permit-consume-v1",b.permitId,b.permit,b.installationId,b.nonce,r.keyDigest].join("\n"));
    if(!k||k.digest!==r.keyDigest)return res.status(409).json({error:"permit_not_available"});
    const credential=randomBytes(32).toString("base64url"),expiresAt=await rpc("consume_production_voice_native_permit",{p:r.session,...args,k:k.digest,credential:digest(credential)});
    return typeof expiresAt==="string"?res.json({credential,scope:r.session,expiresAt}):res.status(409).json({error:"permit_not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/installations/:installationId/challenge",async(req,res)=>{
   try{
     if(!configGate(deps.env))return res.status(404).json({error:"not_available"});
     const a=await authorized(req,"challenge");if(!a)return res.status(401).json({error:"not_authorized"});
     if(!exact(req.body||{},[]))return res.status(400).json({error:"invalid_request"});
     if(!productionVoiceInstallScopeAllowed(a.session,deps.env,Date.now()))return res.status(404).json({error:"not_available"});
     const authority=await build(a.session);if(!authority)return res.status(503).json({error:"not_available"});
     const c=await authority.issue(a.session);return c?res.json(c):res.status(409).json({error:"challenge_not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/installations/:installationId/register",async(req,res)=>{
   try{
     if(!configGate(deps.env))return res.status(404).json({error:"not_available"});
     const a=await authorized(req,"register");if(!a)return res.status(401).json({error:"not_authorized"});
     if(!enrollment(req.body)||a.keyDigest&&publicKey(req.body.publicKeySpki)?.digest!==a.keyDigest)return res.status(400).json({error:"invalid_request"});
     if(!productionVoiceInstallScopeAllowed(a.session,deps.env,Date.now()))return res.status(404).json({error:"not_available"});
     const authority=await build(a.session);if(!authority)return res.status(503).json({error:"not_available"});
     const r=await authority.register(a.session,req.body);
     if(!r)return res.status(409).json({error:"registration_not_confirmed"});
     if(deps.env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED==="true"){
       if(!bridgeGate(deps.env)||!a.keyDigest)return res.status(409).json({error:"lease_not_confirmed"});
       const renewalCredential=randomBytes(32).toString("base64url"),revocationReceipt=randomBytes(32).toString("base64url");
       const expiresAt=await rpc("issue_production_voice_delivery_lease",{p:a.session,k:a.keyDigest,spki:req.body.publicKeySpki,r:digest(renewalCredential),v:digest(revocationReceipt)});
       if(typeof expiresAt!=="string")return res.status(409).json({error:"lease_not_confirmed"});
       return res.json({registered:true,installationId:r.installationId,deliveryLease:{expiresAt,renewalCredential,revocationReceipt}});
     }
     return res.json({registered:true,installationId:r.installationId});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/installations/:installationId/lease/renew",async(req,res)=>{
  try{
   if(!bridgeGate(deps.env)||deps.env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED!=="true")return res.status(404).json({error:"not_available"});
   const b=req.body,installation=String(req.params.installationId);
   const renewal=String(req.headers.authorization||"").match(/^OyiVoiceLease ([A-Za-z0-9_-]+)$/)?.[1];
   if(req.headers.origin||Object.keys(req.query||{}).length||!ID.test(installation)||req.rawHeaders.filter((x,i)=>i%2===0&&x.toLowerCase()==="authorization").length!==1||!canonical(renewal,32)||
    !exact(b,["nonce","signature","attestation"])||!canonical(b.nonce,32)||!exact(b.attestation,["kind","keyId","object"])||b.attestation.kind!=="assertion"||
    !string(b.attestation.keyId,44,/^[A-Za-z0-9+/]{43}=$/)||!string(b.attestation.object,MAX_ATTEST,B64))return res.status(400).json({error:"invalid_request"});
   const r=digest(renewal!),record=await rpc("read_production_voice_renewal",{r,i:installation}) as {session:VoiceInstallSession;spki:string;keyDigest:string;attestedKeyDigest:string}|null;
   if(!record||record.session.installationId!==installation||!productionVoiceInstallScopeAllowed(record.session,deps.env,Date.now()))return res.status(409).json({error:"lease_not_confirmed"});
   const s=record.session,transcript=["oyi-production-voice-delivery-lease-renew-v1",renewal,s.installationId,s.actorId,s.sessionId,s.estateId,s.homeId,s.surface,b.nonce].join("\n");
   const k=proof(record.spki,b.signature,transcript);if(!k||k.digest!==record.keyDigest)return res.status(409).json({error:"lease_not_confirmed"});
   const ports=await buildPorts(s);
   const att=ports?await ports.verifyAppAttest({session:s,transcriptDigest:digest(transcript),publicKeyDigest:k.digest,attestation:b.attestation}):null;
   if(!att||att.attestedKeyDigest!==record.attestedKeyDigest||!productionVoiceInstallScopeAllowed(s,deps.env,Date.now())||deps.env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED!=="true")return res.status(409).json({error:"lease_not_confirmed"});
   const renewalCredential=randomBytes(32).toString("base64url"),expiresAt=await rpc("renew_production_voice_delivery_lease",{p:s,r,n:digest(renewalCredential),k:k.digest,att:att.attestedKeyDigest});
   return typeof expiresAt==="string"?res.json({expiresAt,renewalCredential}):res.status(409).json({error:"lease_not_confirmed"});
  }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/installations/:installationId/lease/revoke",async(req,res)=>{
  try{
   // Receipt is revoke-only and exact prior generation; works after flags off.
   const installation=String(req.params.installationId),b=req.body;
   if(req.headers.origin||req.headers.authorization||Object.keys(req.query||{}).length||!ID.test(installation)||!exact(b,["receipt"])||!canonical(b.receipt,32))return res.status(400).json({error:"invalid_request"});
   const revoked=await rpc("revoke_production_voice_delivery_receipt",{v:digest(b.receipt as string),i:installation});
   return revoked===true?res.json({revoked:true}):res.status(409).json({error:"receipt_not_confirmed"});
  }catch{return res.status(503).json({error:"not_available"});}
 });
 // Revocation intentionally independent of flags and enrollment dependencies,
 // but only the signed JWT's exact generation/installation is authorized.
 router.post("/installations/:installationId/revoke",async(req,res)=>{
   try{
     const a=await authorized(req,"revoke");if(!a)return res.status(401).json({error:"not_authorized"});
     if(!exact(req.body||{},[]))return res.status(400).json({error:"invalid_request"});
     const revoked=await rpc("revoke_production_voice_session",{p:a.session});
     return revoked===true?res.json({revoked:true}):res.status(503).json({error:"not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 // Do not invoke generic error logger with enrollment body raw details.
 router.use((err:unknown,_req:Request,res:express.Response,_next:express.NextFunction)=>{
   res.set("Cache-Control","no-store").status((err as {status?:number})?.status===413?413:400).json({error:"invalid_request"});
 });
 return router;
}
