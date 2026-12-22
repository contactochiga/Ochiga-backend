import express,{type Request} from "express";
import jwt from "jsonwebtoken";
import {createHash} from "node:crypto";
import {access,constants} from "node:fs/promises";
import {ProductionVoiceInstallAuthority,productionVoiceInstallScopeAllowed,type ProductionVoiceInstallPorts,type VoiceInstallSession,type VoiceInstallEnrollment} from "../services/internalCalls/productionVoiceInstallAuthority";
import {voiceSessionFromVerifiedLoginClaims,revokeVoiceSessionAfterVerifiedLogout} from "../services/internalCalls/productionVoiceLoginAuthority";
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
function verified(req:Request,key?:string){
 if(!key||req.headers.origin||Object.keys(req.query||{}).length)return null;
 // Native URLSession path only; no browser origin or duplicate Authorization.
 const count=req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()==="authorization").length;
 const token=typeof req.headers.authorization==="string"?req.headers.authorization.match(/^Bearer ([^\s]+)$/i)?.[1]:null;
 if(count!==1||!token||token.length>8192)return null;
 try{
  const claims=jwt.verify(token,key,{algorithms:["HS256"]}),session=voiceSessionFromVerifiedLoginClaims(claims);
  if(!session||session.installationId!==req.params.installationId)return null;
  if(req.headers["x-oyi-estate-id"]!==undefined&&req.headers["x-oyi-estate-id"]!==session.estateId||
     req.headers["x-oyi-home-id"]!==undefined&&req.headers["x-oyi-home-id"]!==session.homeId)return null;
  return {claims,session};
 }catch{return null;}
}
/** Mount ahead of generic HTTP body logging. No caller-supplied context, raw
 * token response, push delivery or call-ready marker. Default-off and exact
 * production canary gates are kept at every proof transition. */
export function createProductionVoiceEnrollmentRouter(deps:Dependencies){
 const router=express.Router();
 router.use(express.json({limit:"200kb",strict:true}));
 router.use((_req,res,next)=>{res.set("Cache-Control","no-store");next();});
 async function build(session:VoiceInstallSession){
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
   return new ProductionVoiceInstallAuthority(deps.env,{
     rpc:deps.rpc,freshLoginIsCurrent:async()=>false,sessionIsCurrent:current,
     verifyAppAttest:createProductionVoiceAppleAttestVerifier({env:deps.env,rpc:deps.rpc,policyForSurface:surface=>surface===session.surface?policy:null}),
     protectToken:(s,digest,token)=>sealer.seal("apns-production-token",s,digest,token)
   });
 }
 router.post("/installations/:installationId/challenge",async(req,res)=>{
   try{
     if(!configGate(deps.env))return res.status(404).json({error:"not_available"});
     const a=verified(req,deps.appJwtKey);if(!a)return res.status(401).json({error:"not_authorized"});
     if(!exact(req.body||{},[]))return res.status(400).json({error:"invalid_request"});
     if(!productionVoiceInstallScopeAllowed(a.session,deps.env,Date.now()))return res.status(404).json({error:"not_available"});
     const authority=await build(a.session);if(!authority)return res.status(503).json({error:"not_available"});
     const c=await authority.issue(a.session);return c?res.json(c):res.status(409).json({error:"challenge_not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 router.post("/installations/:installationId/register",async(req,res)=>{
   try{
     if(!configGate(deps.env))return res.status(404).json({error:"not_available"});
     const a=verified(req,deps.appJwtKey);if(!a)return res.status(401).json({error:"not_authorized"});
     if(!enrollment(req.body))return res.status(400).json({error:"invalid_request"});
     if(!productionVoiceInstallScopeAllowed(a.session,deps.env,Date.now()))return res.status(404).json({error:"not_available"});
     const authority=await build(a.session);if(!authority)return res.status(503).json({error:"not_available"});
     const r=await authority.register(a.session,req.body);
     return r?res.json({registered:true,installationId:r.installationId}):res.status(409).json({error:"registration_not_confirmed"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 // Revocation intentionally independent of flags and enrollment dependencies,
 // but only the signed JWT's exact generation/installation is authorized.
 router.post("/installations/:installationId/revoke",async(req,res)=>{
   try{
     const a=verified(req,deps.appJwtKey);if(!a)return res.status(401).json({error:"not_authorized"});
     if(!exact(req.body||{},[]))return res.status(400).json({error:"invalid_request"});
     const r=await revokeVoiceSessionAfterVerifiedLogout(a.claims,deps.rpc);
     return r.ok?res.json({revoked:true}):res.status(503).json({error:"not_available"});
   }catch{return res.status(503).json({error:"not_available"});}
 });
 // Do not invoke generic error logger with enrollment body raw details.
 router.use((err:unknown,_req:Request,res:express.Response,_next:express.NextFunction)=>{
   res.set("Cache-Control","no-store").status((err as {status?:number})?.status===413?413:400).json({error:"invalid_request"});
 });
 return router;
}
