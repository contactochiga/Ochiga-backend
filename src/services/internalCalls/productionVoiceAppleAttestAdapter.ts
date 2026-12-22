import {appleAppAttestRegistrationClientHash,verifyAppleAppAttestation,verifyAppleAppAssertion,type AppleAttestPolicy} from "./appleAppAttestVerifier";
import {productionVoiceInstallScopeAllowed,type ProductionVoiceInstallPorts,type VoiceInstallSession} from "./productionVoiceInstallAuthority";

type Rpc=ProductionVoiceInstallPorts["rpc"];
const HEX=/^[a-f0-9]{64}$/;
const B64=/^[A-Za-z0-9_-]+$/;
function decode(v:unknown,max:number){
 if(typeof v!=="string"||v.length>max||!B64.test(v))return null;
 const b=Buffer.from(v,"base64url");return b.toString("base64url")===v?b:null;
}
function keyIdDigest(id:unknown){if(typeof id!=="string")return null;const b=Buffer.from(id,"base64");return b.length===32&&b.toString("base64")===id?b.toString("hex"):null;}
type Options={env:NodeJS.ProcessEnv;rpc:Rpc;policyForSurface:(surface:VoiceInstallSession["surface"])=>AppleAttestPolicy|null};
/** Real crypto and durable counter adapter, still unmounted and default off.
 * The trusted configuration must supply independent full PKIX and Apple
 * receipt validators; there is no default trust root or permissive fallback. */
export function createProductionVoiceAppleAttestVerifier(options:Options):ProductionVoiceInstallPorts["verifyAppAttest"]{
 return async input=>{
  try{
   const {session,transcriptDigest,publicKeyDigest,attestation}=input;
   const allowed=()=>options.env.OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED==="true"&&productionVoiceInstallScopeAllowed(session,options.env,Date.now());
   if(!allowed()||!attestation||typeof attestation!=="object"||Array.isArray(attestation))return null;
   const a=attestation as Record<string,unknown>;
   if(Object.keys(a).sort().join(",")!=="keyId,kind,object"||!["attestation","assertion"].includes(String(a.kind)))return null;
   const keyDigest=keyIdDigest(a.keyId),object=decode(a.object,180000),p=options.policyForSurface(session.surface);
   if(!keyDigest||!object||!p)return null;
   const clientDataHash=appleAppAttestRegistrationClientHash(transcriptDigest,publicKeyDigest);
   const got=await options.rpc("read_production_voice_attest_key",{p:session,app:p.appId});
   if(got.error||!got.data||typeof got.data!=="object"||Array.isArray(got.data)||!allowed())return null;
   const existing=got.data as Record<string,unknown>;
   if(a.kind==="attestation"){
     if(Object.keys(existing).length!==0)return null;
     const verified=await verifyAppleAppAttestation({attestation:object,keyId:String(a.keyId),clientDataHash},p);
     if(!verified||verified.keyDigest!==keyDigest||!allowed())return null;
     const r=await options.rpc("store_production_voice_attest_key",{p:session,app:p.appId,k:keyDigest,spki:verified.publicKeySpki.toString("base64url"),r:verified.receiptDigest});
     if(r.error||r.data!==true||!allowed())return null;
   }else{
     if(existing.keyDigest!==keyDigest||!HEX.test(keyDigest)||!Number.isSafeInteger(existing.counter))return null;
     const spki=decode(existing.publicKeySpki,160);if(!spki)return null;
     const previousCounter=Number(existing.counter);
     const verified=verifyAppleAppAssertion({assertion:object,clientDataHash,publicKeySpki:spki,previousCounter},p);
     if(!verified||!allowed())return null;
     // Atomic strictly-increasing counter CAS; concurrent replay can only
     // succeed once, including across processes or replacement login.
     const r=await options.rpc("advance_production_voice_attest_counter",{p:session,app:p.appId,k:keyDigest,prior:previousCounter,next_counter:verified.counter});
     if(r.error||r.data!==true||!allowed())return null;
   }
   return {verified:true,transcriptDigest,publicKeyDigest,installationId:session.installationId,attestedKeyDigest:keyDigest};
  }catch{return null;}
 };
}
